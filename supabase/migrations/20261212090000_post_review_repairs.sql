-- Forward-only repairs from the final independent assessment review.
--
-- * order numbers keep growing past four digits instead of lpad-truncating
-- * phone values must contain a plausible dialable shape (not punctuation only)
-- * private technician contact data supports optional assignment drafts
-- * reschedule attribution is captured at event time, including Unassigned
-- * scoped reschedule totals include events with no technician

create or replace function public.format_order_number(p_value bigint)
returns text
language sql
immutable
parallel safe
set search_path = public, pg_temp
as $$
  select 'ORDER' || lpad(
    p_value::text,
    greatest(4, char_length(p_value::text)),
    '0'
  );
$$;

revoke all on function public.format_order_number(bigint) from public, anon, authenticated;

alter table public.orders
  alter column order_no set default public.format_order_number(
    nextval('public.order_no_seq')::bigint
  );

create or replace function public.valid_customer_phone(p_phone text)
returns boolean
language sql
immutable
parallel safe
set search_path = public, pg_temp
as $$
  select p_phone is not null
    and char_length(btrim(p_phone)) between 7 and 20
    and char_length(regexp_replace(btrim(p_phone), '\D', '', 'g')) between 8 and 15
    and btrim(p_phone) ~ '^[+]?[0-9][0-9[:space:]()/-]{5,18}[0-9]$';
$$;

revoke all on function public.valid_customer_phone(text) from public, anon, authenticated;

alter table public.orders
  drop constraint if exists orders_customer_phone_format_ck;

-- Enforce phone shape only when the phone is inserted or changed. A plain
-- NOT VALID table constraint would still be checked on every update to a
-- legacy row, breaking unrelated workflow mutations. Existing hosted values
-- remain untouched and can be remediated separately without blocking release.
create or replace function public.enforce_customer_phone()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.valid_customer_phone(new.customer_phone) then
    perform public.rpc_error('VALIDATION', 'Enter a valid customer phone number.');
  end if;
  return new;
end;
$$;
revoke all on function public.enforce_customer_phone() from public, anon, authenticated;
drop trigger if exists orders_customer_phone_before_write on public.orders;
create trigger orders_customer_phone_before_write
before insert or update of customer_phone on public.orders
for each row execute function public.enforce_customer_phone();

-- Contact destinations are private to admins; do not widen the existing
-- profiles directory that managers and technicians can already read.
create table if not exists public.technician_contacts (
  technician_id uuid primary key references public.profiles (id) on delete cascade,
  contact_phone text not null check (public.valid_customer_phone(contact_phone)),
  updated_at timestamptz not null default now()
);
alter table public.technician_contacts enable row level security;
revoke all on table public.technician_contacts from public, anon, authenticated;
grant select, insert, update, delete on table public.technician_contacts to service_role;

-- Recover assignment metadata only where the historical evidence is
-- unambiguous. Direct seed/legacy fixtures also wrote one notification per
-- assignment to the recipient, so use that recipient as a conservative
-- secondary source when it matches the current assignment.
create or replace function public.capture_assignment_event_technician()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_technician uuid;
  v_notification_technician uuid;
begin
  if new.event_type not in ('assigned', 'reassigned', 'rescheduled')
     or new.metadata ? 'technician_id' then
    return new;
  end if;

  -- Reschedule_order() writes an explicit event-time snapshot. Direct fixture
  -- inserts may omit it; the parent order is the correct value for that new
  -- event, including JSON null when it is currently unassigned.
  if new.event_type = 'rescheduled' then
    select o.assigned_technician_id into v_technician
    from public.orders o where o.id = new.order_id;
    new.metadata := new.metadata || jsonb_build_object('technician_id', v_technician);
    return new;
  end if;

  -- BEFORE INSERT: the new row is not visible yet. Zero existing assignments
  -- means this is unambiguously the original assignment event.
  if (
    select count(*) from public.order_events a
    where a.order_id = new.order_id and a.event_type in ('assigned', 'reassigned')
  ) = 0 then
    select o.assigned_technician_id into v_technician
    from public.orders o where o.id = new.order_id;
    if v_technician is not null then
      new.metadata := new.metadata || jsonb_build_object('technician_id', v_technician);
    end if;
  elsif new.event_type = 'assigned' then
    -- Older seed functions inserted `assigned` plus a recipient notification
    -- in the same fixture. Only trust exactly one matching notification.
    if (
      select count(*) from public.notifications n
      where n.order_id = new.order_id
        and n.type = 'technician_assigned'
        and n.recipient_user_id is not null
        and n.created_at = new.created_at
    ) = 1 then
      select n.recipient_user_id into v_notification_technician
      from public.notifications n
      where n.order_id = new.order_id
        and n.type = 'technician_assigned'
        and n.recipient_user_id is not null
        and n.created_at = new.created_at;
      new.metadata := new.metadata || jsonb_build_object(
        'technician_id', v_notification_technician
      );
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.capture_assignment_event_technician() from public, anon, authenticated;
drop trigger if exists order_events_capture_assignment on public.order_events;
create trigger order_events_capture_assignment
before insert on public.order_events
for each row execute function public.capture_assignment_event_technician();

/**
 * Idempotent legacy attribution repair. Kept as a service-only callable so the
 * exact same backfill can be tested against simulated pre-repair records. It
 * is not granted to application roles.
 */
create or replace function public.repair_legacy_order_attribution()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_repaired integer := 0;
  v_changed integer;
begin
  -- Seed/legacy assignment events with an explicit recipient notification.
  update public.order_events e
  set metadata = e.metadata || jsonb_build_object('technician_id', n.recipient_user_id)
  from public.notifications n
  where e.order_id = n.order_id
    and e.event_type in ('assigned', 'reassigned')
    and not (e.metadata ? 'technician_id')
    and n.type = 'technician_assigned'
    and n.recipient_user_id is not null
    and n.created_at = e.created_at;
  get diagnostics v_changed = row_count;
  v_repaired := v_repaired + v_changed;

  -- If there is exactly one assignment event for the order, the current
  -- assigned technician is safe only when no later reassignment event exists.
  update public.order_events e
  set metadata = e.metadata || jsonb_build_object('technician_id', o.assigned_technician_id)
  from public.orders o
  where e.order_id = o.id
    and e.event_type in ('assigned', 'reassigned')
    and not (e.metadata ? 'technician_id')
    and o.assigned_technician_id is not null
    and (
      select count(*) from public.order_events a
      where a.order_id = o.id and a.event_type in ('assigned', 'reassigned')
    ) = 1;
  get diagnostics v_changed = row_count;
  v_repaired := v_repaired + v_changed;

  -- Snapshot each legacy reschedule from the latest assignment event at that
  -- point in the timeline, provided that event itself has a known assignment.
  update public.order_events e
  set metadata = e.metadata || jsonb_build_object(
    'technician_id',
    (
      select a.metadata->'technician_id'
      from public.order_events a
      where a.order_id = e.order_id
        and a.event_type in ('assigned', 'reassigned')
        and (a.created_at < e.created_at or (a.created_at = e.created_at and a.event_seq < e.event_seq))
      order by a.created_at desc, a.event_seq desc
      limit 1
    )
  )
  where e.event_type = 'rescheduled'
    and not (e.metadata ? 'technician_id')
    and exists (
      select 1 from public.order_events a
      where a.order_id = e.order_id
        and a.event_type in ('assigned', 'reassigned')
        and (a.created_at < e.created_at or (a.created_at = e.created_at and a.event_seq < e.event_seq))
    )
    and (
      select a.metadata ? 'technician_id'
      from public.order_events a
      where a.order_id = e.order_id
        and a.event_type in ('assigned', 'reassigned')
        and (a.created_at < e.created_at or (a.created_at = e.created_at and a.event_seq < e.event_seq))
      order by a.created_at desc, a.event_seq desc
      limit 1
    );
  get diagnostics v_changed = row_count;
  v_repaired := v_repaired + v_changed;

  -- No assignment event at all: this reschedule was intentionally Unassigned.
  update public.order_events e
  set metadata = e.metadata || jsonb_build_object('technician_id', null)
  where e.event_type = 'rescheduled'
    and not (e.metadata ? 'technician_id')
    and not exists (
      select 1 from public.order_events a
      where a.order_id = e.order_id
        and a.event_type in ('assigned', 'reassigned')
        and (a.created_at < e.created_at or (a.created_at = e.created_at and a.event_seq < e.event_seq))
    );
  get diagnostics v_changed = row_count;
  v_repaired := v_repaired + v_changed;

  -- A metadata-less assignment followed by a metadata-bearing reassignment is
  -- genuinely ambiguous. Mark it unresolved instead of guessing an older tech.
  update public.order_events e
  set metadata = e.metadata || jsonb_build_object('attribution_unresolved', true)
  where e.event_type = 'rescheduled'
    and not (e.metadata ? 'technician_id')
    and not (e.metadata ? 'attribution_unresolved');
  get diagnostics v_changed = row_count;
  v_repaired := v_repaired + v_changed;

  return v_repaired;
end;
$$;
revoke all on function public.repair_legacy_order_attribution() from public, anon, authenticated;
grant execute on function public.repair_legacy_order_attribution() to service_role;

select public.repair_legacy_order_attribution();

create or replace function public.create_order(
  p_customer_name text,
  p_customer_phone text,
  p_service_address text,
  p_problem_description text,
  p_service_type_id uuid,
  p_quoted_price_sen bigint,
  p_assigned_technician_id uuid default null,
  p_admin_notes text default null,
  p_branch_id uuid default null,
  p_scheduled_at timestamptz default null
)
returns public.orders
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller public.profiles;
  v_branch_id uuid;
  v_order public.orders;
  v_tech public.profiles;
begin
  v_caller := public.require_caller();
  perform public.require_role(v_caller, 'admin');

  if char_length(btrim(p_customer_name)) not between 1 and 120 then
    perform public.rpc_error('VALIDATION', 'Customer name is required (max 120).');
  end if;
  if not public.valid_customer_phone(p_customer_phone) then
    perform public.rpc_error('VALIDATION', 'Enter a valid customer phone number.');
  end if;
  if char_length(btrim(p_service_address)) not between 1 and 500 then
    perform public.rpc_error('VALIDATION', 'Service address is required (max 500).');
  end if;
  if char_length(btrim(p_problem_description)) not between 1 and 2000 then
    perform public.rpc_error('VALIDATION', 'Problem description is required (max 2000).');
  end if;
  if p_quoted_price_sen is null or p_quoted_price_sen < 0 then
    perform public.rpc_error('VALIDATION', 'Quoted price must be a non-negative amount.');
  end if;
  if p_admin_notes is not null and char_length(p_admin_notes) > 2000 then
    perform public.rpc_error('VALIDATION', 'Admin notes are too long.');
  end if;
  if not exists (select 1 from public.service_types st where st.id = p_service_type_id and st.active = true) then
    perform public.rpc_error('VALIDATION', 'Select an active service type.');
  end if;

  v_branch_id := coalesce(p_branch_id, v_caller.branch_id);
  if v_branch_id is null then
    perform public.rpc_error('VALIDATION', 'Choose a branch for this order.');
  end if;
  if not public.profile_in_branch_scope(v_caller, v_branch_id) then
    perform public.rpc_error('FORBIDDEN', 'You cannot create orders for that branch.');
  end if;

  insert into public.orders (
    branch_id, customer_name, customer_phone, service_address,
    problem_description, service_type_id, quoted_price_sen,
    admin_notes, scheduled_at, created_by, status
  ) values (
    v_branch_id, btrim(p_customer_name), btrim(p_customer_phone), btrim(p_service_address),
    btrim(p_problem_description), p_service_type_id, p_quoted_price_sen,
    nullif(btrim(coalesce(p_admin_notes, '')), ''), p_scheduled_at, v_caller.id, 'new'
  ) returning * into v_order;

  insert into public.order_events (order_id, event_type, from_status, to_status, actor_id, metadata)
  values (v_order.id, 'order_created', null, 'new', v_caller.id,
          jsonb_build_object('order_no', v_order.order_no));

  if p_assigned_technician_id is not null then
    select * into v_tech from public.profiles
      where id = p_assigned_technician_id and role = 'technician' and active = true;
    if not found then
      perform public.rpc_error('VALIDATION', 'Assigned technician must be an active technician.');
    end if;
    if v_tech.all_branches or v_tech.branch_id is distinct from v_branch_id then
      perform public.rpc_error('VALIDATION', 'Assigned technician must belong to the order branch.');
    end if;

    update public.orders
      set assigned_technician_id = v_tech.id, status = 'assigned', version = version + 1
      where id = v_order.id
      returning * into v_order;

    insert into public.order_events (order_id, event_type, from_status, to_status, actor_id, metadata)
    values (v_order.id, 'assigned', 'new', 'assigned', v_caller.id,
            jsonb_build_object('technician_id', v_tech.id));

    insert into public.notifications (order_id, type, recipient_user_id, message_text, status)
    values (
      v_order.id, 'technician_assigned', v_tech.id,
      'New job ' || v_order.order_no || ' assigned to you.', 'unread'
    );
  end if;

  return v_order;
end;
$$;

revoke all on function public.create_order(text, text, text, text, uuid, bigint, uuid, text, uuid, timestamptz) from public, anon;
grant execute on function public.create_order(text, text, text, text, uuid, bigint, uuid, text, uuid, timestamptz) to authenticated;

create or replace function public.reschedule_order(
  p_order_id uuid,
  p_expected_version integer,
  p_scheduled_at timestamptz,
  p_reason text
)
returns public.orders
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller public.profiles;
  v_order public.orders;
begin
  v_caller := public.require_caller();
  perform public.require_role(v_caller, 'admin');
  v_order := public.assert_order_visible(v_caller, p_order_id);
  v_order := public.lock_order(p_order_id, p_expected_version);

  if v_order.status not in ('new', 'assigned', 'in_progress') then
    perform public.rpc_error('CONFLICT', 'Only New, Assigned or In Progress jobs can be rescheduled.');
  end if;
  if p_reason is null or char_length(btrim(p_reason)) not between 1 and 500 then
    perform public.rpc_error('VALIDATION', 'A reschedule reason (max 500) is required.');
  end if;
  if p_scheduled_at is null then
    perform public.rpc_error('VALIDATION', 'A new scheduled date is required.');
  end if;

  update public.orders
    set scheduled_at = p_scheduled_at, version = version + 1
    where id = v_order.id returning * into v_order;

  -- Preserve assignment at the moment of the event. A later reassignment must
  -- not rewrite this job's reschedule history. JSON null intentionally means
  -- the job was unassigned at this point.
  insert into public.order_events (order_id, event_type, from_status, to_status, actor_id, metadata)
  values (v_order.id, 'rescheduled', v_order.status, v_order.status, v_caller.id,
          jsonb_build_object(
            'scheduled_at', p_scheduled_at,
            'reason', btrim(p_reason),
            'technician_id', v_order.assigned_technician_id
          ));

  return v_order;
end;
$$;

revoke all on function public.reschedule_order(uuid, integer, timestamptz, text) from public, anon;
grant execute on function public.reschedule_order(uuid, integer, timestamptz, text) to authenticated;

create or replace function public.event_assigned_technician(
  p_metadata jsonb,
  p_order_id uuid,
  p_event_created_at timestamptz,
  p_event_seq bigint
)
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when coalesce((p_metadata->>'attribution_unresolved')::boolean, false) then null
    -- JSON null is an intentional event-time value: the job was unassigned.
    -- Only a missing key requires the legacy assignment-history fallback.
    when jsonb_typeof(p_metadata -> 'technician_id') = 'null' then null
    when p_metadata ? 'technician_id' then nullif(p_metadata->>'technician_id', '')::uuid
    else null
  end;
$$;

revoke all on function public.event_assigned_technician(jsonb, uuid, timestamptz, bigint) from public, anon, authenticated;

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
      count(sc.id) filter (
        where sc.completed_at >= p_start and sc.completed_at < p_end
          and (v_caller.all_branches or o.branch_id = v_caller.branch_id)
          and (p_branch_id is null or o.branch_id = p_branch_id)
      ),
      coalesce(sum(sc.final_amount_sen) filter (
        where sc.completed_at >= p_start and sc.completed_at < p_end
          and (v_caller.all_branches or o.branch_id = v_caller.branch_id)
          and (p_branch_id is null or o.branch_id = p_branch_id)
      ), 0)::bigint,
      (
        select count(*)
        from public.order_events e
        join public.orders o2 on o2.id = e.order_id
        where e.event_type = 'rescheduled'
          and e.created_at >= p_start and e.created_at < p_end
          and public.event_assigned_technician(
            e.metadata, e.order_id, e.created_at, e.event_seq
          ) = p.id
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

revoke all on function public.metric_technician_leaderboard(timestamptz, timestamptz, uuid) from public, anon;
grant execute on function public.metric_technician_leaderboard(timestamptz, timestamptz, uuid) to authenticated;

/** Scoped reschedule event totals, including jobs that were Unassigned. */
create or replace function public.metric_reschedule_summary(
  p_start timestamptz,
  p_end timestamptz,
  p_branch_id uuid default null
)
returns table (total_events bigint, unassigned_events bigint)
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
  if p_start is null or p_end is null or p_end <= p_start then
    perform public.rpc_error('VALIDATION', 'A valid date range is required.');
  end if;
  if p_end - p_start > interval '90 days' then
    perform public.rpc_error('VALIDATION', 'Reschedule metric range cannot exceed 90 days.');
  end if;

  return query
    select
      count(*)::bigint,
      count(*) filter (
        where public.event_assigned_technician(
          e.metadata, e.order_id, e.created_at, e.event_seq
        ) is null
          and not coalesce((e.metadata->>'attribution_unresolved')::boolean, false)
      )::bigint
    from public.order_events e
    join public.orders o on o.id = e.order_id
    where e.event_type = 'rescheduled'
      and e.created_at >= p_start and e.created_at < p_end
      and (v_caller.all_branches or o.branch_id = v_caller.branch_id)
      and (p_branch_id is null or o.branch_id = p_branch_id);
end;
$$;

revoke all on function public.metric_reschedule_summary(timestamptz, timestamptz, uuid) from public, anon;
grant execute on function public.metric_reschedule_summary(timestamptz, timestamptz, uuid) to authenticated;

-- Admin-only technician directory for assignment, including the optional
-- synthetic contact destination. Changing the return shape is forward-only.
drop function if exists public.list_technicians();
create function public.list_technicians()
returns table (
  id uuid,
  display_name text,
  branch_id uuid,
  branch_name text,
  contact_phone text
)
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
    select
      p.id,
      p.display_name,
      p.branch_id,
      b.name,
      case when v_caller.role = 'admin' then tc.contact_phone else null end
    from public.profiles p
    join public.branches b on b.id = p.branch_id
    left join public.technician_contacts tc on tc.technician_id = p.id
    where p.role = 'technician' and p.active = true
      and (v_caller.all_branches or p.branch_id = v_caller.branch_id)
    order by p.display_name, p.id;
end;
$$;

revoke all on function public.list_technicians() from public, anon;
grant execute on function public.list_technicians() to authenticated;

/** Admin-only optional contact destination for assignment drafts. */
create or replace function public.update_technician_contact(
  p_technician_id uuid,
  p_contact_phone text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller public.profiles;
  v_tech public.profiles;
  v_phone text := nullif(btrim(coalesce(p_contact_phone, '')), '');
begin
  v_caller := public.require_caller();
  perform public.require_role(v_caller, 'admin');
  select * into v_tech from public.profiles
    where id = p_technician_id and role = 'technician' and active = true;
  if not found then
    perform public.rpc_error('NOT_FOUND', 'Technician not found.');
  end if;
  if not public.profile_in_branch_scope(v_caller, v_tech.branch_id) then
    perform public.rpc_error('FORBIDDEN', 'That technician is outside your scope.');
  end if;
  if v_phone is not null and not public.valid_customer_phone(v_phone) then
    perform public.rpc_error('VALIDATION', 'Enter a valid technician contact number.');
  end if;
  if v_phone is null then
    delete from public.technician_contacts where technician_id = v_tech.id;
  else
    insert into public.technician_contacts (technician_id, contact_phone, updated_at)
    values (v_tech.id, v_phone, now())
    on conflict (technician_id) do update
      set contact_phone = excluded.contact_phone, updated_at = now();
  end if;
end;
$$;

revoke all on function public.update_technician_contact(uuid, text) from public, anon;
grant execute on function public.update_technician_contact(uuid, text) to authenticated;