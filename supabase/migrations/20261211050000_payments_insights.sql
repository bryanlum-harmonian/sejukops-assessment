-- Optional payment recording, daily completion aggregates, bounded read-only
-- workload insight, and forward-only workflow hardening (P1/P2).
--
-- This migration is intentionally additive/forward-only: hosted environments
-- that already applied the seven P0 migrations receive the same final schema
-- by applying this eighth migration. Core completion authority remains in
-- complete_order; payment is a record of money already received, not online
-- payment processing or collected-revenue accounting.

-- ---------- Money invariants (database-enforced, matching app/Zod bounds) ----------
alter table public.orders
  add constraint orders_quoted_price_max_ck check (quoted_price_sen <= 1000000000) not valid;
alter table public.orders validate constraint orders_quoted_price_max_ck;

alter table public.service_completions
  add constraint completions_extra_max_ck check (extra_charges_sen <= 1000000000) not valid;
alter table public.service_completions validate constraint completions_extra_max_ck;
alter table public.service_completions
  add constraint completions_final_max_ck check (final_amount_sen <= 1000000000) not valid;
alter table public.service_completions validate constraint completions_final_max_ck;

alter table public.payments
  add constraint payments_amount_max_ck check (amount_sen <= 1000000000) not valid;
alter table public.payments validate constraint payments_amount_max_ck;

-- Keep the authoritative completion RPC's validation errors clean when a
-- caller bypasses the app and submits amounts above the supported maximum.
-- The table constraints remain defense in depth; this trigger prevents a raw
-- check-constraint failure from becoming the user-facing error.
create or replace function public.enforce_completion_money_bounds()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.extra_charges_sen > 1000000000 then
    perform public.rpc_error('VALIDATION', 'Extra charges exceeds the allowed maximum.');
  end if;
  if new.final_amount_sen > 1000000000 then
    perform public.rpc_error('VALIDATION', 'Final amount exceeds the allowed maximum.');
  end if;
  return new;
end;
$$;

drop trigger if exists service_completions_money_bounds on public.service_completions;
create trigger service_completions_money_bounds
  before insert on public.service_completions
  for each row execute function public.enforce_completion_money_bounds();

revoke all on function public.enforce_completion_money_bounds() from public, anon, authenticated;

-- A receipt is evidence for at most one payment.
create unique index if not exists payments_receipt_attachment_unique
  on public.payments (receipt_attachment_id) where receipt_attachment_id is not null;

-- ---------- Deterministic event ordering within one transaction ----------
-- now()/transaction timestamps tie for job_done and payment_recorded. A
-- monotonic sequence preserves their actual insertion order.
create sequence if not exists public.order_event_seq;
alter table public.order_events add column if not exists event_seq bigint;
update public.order_events set event_seq = nextval('public.order_event_seq') where event_seq is null;
alter table public.order_events alter column event_seq set default nextval('public.order_event_seq');
alter table public.order_events alter column event_seq set not null;
create index if not exists events_order_seq_idx on public.order_events (order_id, event_seq);

/**
 * Complete a job and optionally record one received payment in the same
 * transaction. The existing complete_order RPC remains the authority for
 * workflow state, money calculation, notifications, and supervisor flags.
 */
create or replace function public.complete_order_with_payment(
  p_order_id uuid,
  p_expected_version integer,
  p_work_done text,
  p_extra_charges_sen bigint,
  p_remarks text default null,
  p_payment_amount_sen bigint default null,
  p_payment_method text default null,
  p_receipt_attachment_id uuid default null
)
returns public.service_completions
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller public.profiles;
  v_completion public.service_completions;
  v_receipt public.job_attachments;
begin
  v_caller := public.require_caller();
  perform public.require_role(v_caller, 'technician');

  if p_payment_amount_sen is null then
    if p_payment_method is not null or p_receipt_attachment_id is not null then
      perform public.rpc_error('VALIDATION', 'Enter a payment amount before selecting a method or receipt.');
    end if;
    return public.complete_order(
      p_order_id, p_expected_version, p_work_done, p_extra_charges_sen, p_remarks
    );
  end if;

  if p_payment_amount_sen <= 0 then
    perform public.rpc_error('VALIDATION', 'Payment amount must be greater than zero.');
  end if;
  if p_payment_amount_sen > 1000000000 then
    perform public.rpc_error('VALIDATION', 'Payment amount exceeds the allowed maximum.');
  end if;
  if p_payment_method is null or p_payment_method not in ('cash', 'bank_transfer', 'card', 'e_wallet', 'other') then
    perform public.rpc_error('VALIDATION', 'Select a valid payment method.');
  end if;
  if p_receipt_attachment_id is not null then
    select * into v_receipt from public.job_attachments where id = p_receipt_attachment_id;
    if not found
       or v_receipt.order_id is distinct from p_order_id
       or v_receipt.purpose <> 'receipt'
       or v_receipt.uploaded_by is distinct from v_caller.id then
      perform public.rpc_error('VALIDATION', 'Receipt does not belong to this job.');
    end if;
  end if;

  v_completion := public.complete_order(
    p_order_id, p_expected_version, p_work_done, p_extra_charges_sen, p_remarks
  );

  if p_payment_amount_sen > v_completion.final_amount_sen then
    perform public.rpc_error('VALIDATION', 'Payment cannot exceed the final job amount.');
  end if;

  insert into public.payments (
    order_id, amount_sen, method, receipt_attachment_id, recorded_by
  ) values (
    p_order_id, p_payment_amount_sen, p_payment_method, p_receipt_attachment_id, v_caller.id
  );

  insert into public.order_events (order_id, event_type, actor_id, metadata)
  values (
    p_order_id, 'payment_recorded', v_caller.id,
    jsonb_build_object(
      'amount_sen', p_payment_amount_sen,
      'method', p_payment_method,
      'receipt_attachment_id', p_receipt_attachment_id
    )
  );

  return v_completion;
end;
$$;

/**
 * Register attachment metadata only after verifying the actual private object
 * and serializing with completion. The order row is locked and reloaded so a
 * completion waiting ahead of this call is observed before accepting metadata.
 */
create or replace function public.register_attachment(
  p_order_id uuid,
  p_object_path text,
  p_file_name text,
  p_mime_type text,
  p_size_bytes bigint,
  p_purpose public.attachment_purpose default 'evidence'
)
returns public.job_attachments
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller public.profiles;
  v_order public.orders;
  v_attachment public.job_attachments;
  v_count integer;
begin
  v_caller := public.require_caller();
  perform public.require_role(v_caller, 'technician');
  v_order := public.assert_order_visible(v_caller, p_order_id);

  if v_order.assigned_technician_id is distinct from v_caller.id then
    perform public.rpc_error('FORBIDDEN', 'Only the assigned technician can attach evidence.');
  end if;

  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    perform public.rpc_error('NOT_FOUND', 'Order not found.');
  end if;
  if v_order.status <> 'in_progress' then
    perform public.rpc_error('CONFLICT', 'Evidence can only be attached while the job is In Progress.');
  end if;
  if p_mime_type not in ('image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm', 'application/pdf') then
    perform public.rpc_error('VALIDATION', 'Unsupported file type.');
  end if;
  if p_size_bytes is null or p_size_bytes <= 0 then
    perform public.rpc_error('VALIDATION', 'File size is required.');
  end if;
  if p_size_bytes > (case
      when p_mime_type in ('image/jpeg', 'image/png', 'image/webp') then 5242880
      when p_mime_type = 'application/pdf' then 10485760
      else 20971520
    end) then
    perform public.rpc_error('VALIDATION', 'File exceeds the allowed size for its type.');
  end if;
  if p_object_path not like ('orders/' || p_order_id::text || '/%') then
    perform public.rpc_error('VALIDATION', 'Invalid object path for this order.');
  end if;
  if p_object_path like '%..%' then
    perform public.rpc_error('VALIDATION', 'Invalid object path.');
  end if;
  if p_object_path !~ ('^orders/' || p_order_id::text || '/[0-9a-f-]+\.[a-z0-9]+$') then
    perform public.rpc_error('VALIDATION', 'Invalid generated object path.');
  end if;
  if char_length(btrim(p_file_name)) not between 1 and 255 then
    perform public.rpc_error('VALIDATION', 'File name is required (max 255).');
  end if;
  if not exists (
    select 1 from storage.objects so
    where so.bucket_id = 'job-evidence'
      and so.name = p_object_path
      and so.owner = auth.uid()
      and so.metadata->>'size' is not null
      and (so.metadata->>'size')::bigint = p_size_bytes
      and so.metadata->>'mimetype' = p_mime_type
  ) then
    perform public.rpc_error('VALIDATION', 'Uploaded object does not match the registered file.');
  end if;

  if p_purpose = 'evidence' then
    select count(*) into v_count from public.job_attachments
      where order_id = v_order.id and purpose = 'evidence';
    if v_count >= 6 then
      perform public.rpc_error('CONFLICT', 'A job can have at most 6 evidence files.');
    end if;
  else
    select count(*) into v_count from public.job_attachments
      where order_id = v_order.id and purpose = 'receipt';
    if v_count >= 1 then
      perform public.rpc_error('CONFLICT', 'Only one receipt attachment is allowed.');
    end if;
  end if;

  insert into public.job_attachments (
    order_id, object_path, file_name, mime_type, size_bytes, purpose, uploaded_by
  ) values (
    v_order.id, p_object_path, btrim(p_file_name), p_mime_type, p_size_bytes, p_purpose, v_caller.id
  ) returning * into v_attachment;

  insert into public.order_events (order_id, event_type, actor_id, metadata)
  values (v_order.id, 'attachment_added', v_caller.id,
          jsonb_build_object('attachment_id', v_attachment.id, 'purpose', p_purpose));

  return v_attachment;
end;
$$;

/** Remove an attachment while the assigned technician's job is In Progress. */
create or replace function public.remove_attachment(p_attachment_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller public.profiles;
  v_attachment public.job_attachments;
  v_order public.orders;
begin
  v_caller := public.require_caller();
  perform public.require_role(v_caller, 'technician');

  select * into v_attachment from public.job_attachments where id = p_attachment_id;
  if not found then
    perform public.rpc_error('NOT_FOUND', 'Attachment not found.');
  end if;

  select * into v_order from public.orders where id = v_attachment.order_id;
  if not found then
    perform public.rpc_error('NOT_FOUND', 'Order not found.');
  end if;
  if v_order.assigned_technician_id is distinct from v_caller.id then
    perform public.rpc_error('FORBIDDEN', 'Attachment cannot be removed at this stage.');
  end if;

  select * into v_order from public.orders where id = v_order.id for update;
  if v_order.status <> 'in_progress' then
    perform public.rpc_error('FORBIDDEN', 'Attachment cannot be removed at this stage.');
  end if;

  delete from public.job_attachments where id = p_attachment_id;
  insert into public.order_events (order_id, event_type, actor_id, metadata)
  values (v_order.id, 'attachment_removed', v_caller.id,
          jsonb_build_object('attachment_id', p_attachment_id));
  return true;
end;
$$;

/**
 * Daily completion aggregate with zero-filled Malaysia calendar days.
 * Used by the dashboard chart; same completion timestamp and scope rules as
 * the KPI metrics. Range is capped to keep reads bounded.
 */
create or replace function public.metric_daily_completions(
  p_start timestamptz,
  p_end timestamptz,
  p_branch_id uuid default null
)
returns table (day date, jobs_completed bigint, total_amount_sen bigint)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller public.profiles;
  v_start_day date;
  v_end_day date;
begin
  v_caller := public.require_caller();
  if v_caller.role not in ('admin', 'manager') then
    perform public.rpc_error('FORBIDDEN', 'Metrics are restricted to managers/admins.');
  end if;
  if p_branch_id is not null and not public.profile_in_branch_scope(v_caller, p_branch_id) then
    perform public.rpc_error('FORBIDDEN', 'That branch is outside your scope.');
  end if;
  if p_start is null or p_end is null or p_end <= p_start then
    perform public.rpc_error('VALIDATION', 'A valid date range is required.');
  end if;
  if p_end - p_start > interval '90 days' then
    perform public.rpc_error('VALIDATION', 'Daily metric range cannot exceed 90 days.');
  end if;

  v_start_day := (p_start at time zone 'Asia/Kuala_Lumpur')::date;
  v_end_day := ((p_end - interval '1 microsecond') at time zone 'Asia/Kuala_Lumpur')::date;

  return query
    with days as (
      select generate_series(v_start_day, v_end_day, interval '1 day')::date as day
    ), scoped as (
      select
        (sc.completed_at at time zone 'Asia/Kuala_Lumpur')::date as scoped_day,
        sc.final_amount_sen
      from public.service_completions sc
      join public.orders o on o.id = sc.order_id
      where sc.completed_at >= p_start and sc.completed_at < p_end
        and (v_caller.all_branches or o.branch_id = v_caller.branch_id)
        and (p_branch_id is null or o.branch_id = p_branch_id)
    )
    select d.day, count(s.scoped_day), coalesce(sum(s.final_amount_sen), 0)::bigint
    from days d
    left join scoped s on s.scoped_day = d.day
    group by d.day
    order by d.day;
end;
$$;

/**
 * P2 workload signal. High active workload is only a manager-review signal,
 * never a performance judgment or automated assignment decision.
 * Threshold: active assigned/in-progress jobs >= 3 AND > 1.5x team mean.
 */
create or replace function public.ai_workload_insight(
  p_start timestamptz,
  p_end timestamptz,
  p_branch_id uuid default null,
  p_limit integer default 20
)
returns table (
  technician_id uuid,
  technician_name text,
  active_jobs bigint,
  scheduled_jobs bigint,
  completed_jobs bigint,
  potential_overload boolean,
  team_mean_active numeric,
  technician_count integer,
  threshold_multiplier numeric,
  min_active_jobs integer
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller public.profiles;
begin
  v_caller := public.require_caller();
  perform public.require_role(v_caller, 'manager');
  if p_branch_id is not null and not public.profile_in_branch_scope(v_caller, p_branch_id) then
    perform public.rpc_error('FORBIDDEN', 'That branch is outside your scope.');
  end if;
  if p_start is null or p_end is null or p_end <= p_start then
    perform public.rpc_error('VALIDATION', 'A valid date range is required.');
  end if;
  if p_end - p_start > interval '90 days' then
    perform public.rpc_error('VALIDATION', 'Workload range cannot exceed 90 days.');
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 50 then
    perform public.rpc_error('VALIDATION', 'Workload row limit must be between 1 and 50.');
  end if;

  return query
    with scoped_tech as (
      select p.id, p.display_name
      from public.profiles p
      where p.role = 'technician' and p.active = true
        and (v_caller.all_branches or p.branch_id = v_caller.branch_id)
        and (p_branch_id is null or p.branch_id = p_branch_id)
    ), active as (
      select o.assigned_technician_id as technician_id, count(*)::bigint as jobs
      from public.orders o
      where o.assigned_technician_id is not null
        and o.status in ('assigned', 'in_progress')
        and (v_caller.all_branches or o.branch_id = v_caller.branch_id)
        and (p_branch_id is null or o.branch_id = p_branch_id)
      group by o.assigned_technician_id
    ), scheduled as (
      select o.assigned_technician_id as technician_id, count(*)::bigint as jobs
      from public.orders o
      where o.assigned_technician_id is not null
        and o.status in ('new', 'assigned', 'in_progress')
        and o.scheduled_at >= p_start and o.scheduled_at < p_end
        and (v_caller.all_branches or o.branch_id = v_caller.branch_id)
        and (p_branch_id is null or o.branch_id = p_branch_id)
      group by o.assigned_technician_id
    ), completed as (
      select sc.technician_id, count(*)::bigint as jobs
      from public.service_completions sc
      join public.orders o on o.id = sc.order_id
      where sc.completed_at >= p_start and sc.completed_at < p_end
        and (v_caller.all_branches or o.branch_id = v_caller.branch_id)
        and (p_branch_id is null or o.branch_id = p_branch_id)
      group by sc.technician_id
    ), stats as (
      select
        count(*)::integer as technician_count,
        coalesce(avg(coalesce(a.jobs, 0)), 0)::numeric as team_mean_active
      from scoped_tech st
      left join active a on a.technician_id = st.id
    )
    select
      st.id,
      st.display_name,
      coalesce(a.jobs, 0),
      coalesce(s.jobs, 0),
      coalesce(c.jobs, 0),
      (coalesce(a.jobs, 0) >= 3 and coalesce(a.jobs, 0) > 1.5 * stats.team_mean_active),
      round(stats.team_mean_active, 2),
      stats.technician_count,
      1.5::numeric,
      3
    from scoped_tech st
    cross join stats
    left join active a on a.technician_id = st.id
    left join scheduled s on s.technician_id = st.id
    left join completed c on c.technician_id = st.id
    order by 6 desc, 3 desc, st.display_name asc, st.id asc
    limit p_limit;
end;
$$;

revoke all on function public.complete_order_with_payment(uuid, integer, text, bigint, text, bigint, text, uuid) from public, anon;
revoke all on function public.metric_daily_completions(timestamptz, timestamptz, uuid) from public, anon;
revoke all on function public.ai_workload_insight(timestamptz, timestamptz, uuid, integer) from public, anon;

grant execute on function public.complete_order_with_payment(uuid, integer, text, bigint, text, bigint, text, uuid) to authenticated;
grant execute on function public.metric_daily_completions(timestamptz, timestamptz, uuid) to authenticated;
grant execute on function public.ai_workload_insight(timestamptz, timestamptz, uuid, integer) to authenticated;