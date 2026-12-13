-- Post-deploy security/correctness hardening for WhatsApp webhooks and
-- supervisor assessments.
--
-- Forward-only: migration 20261212113000 is already applied. This migration
-- narrows supervisor writes to the server, serializes webhook transitions,
-- reconciles early provider callbacks, and rejects stale assignment sends.

-- ---------------------------------------------------------------------------
-- 1. Webhook delivery state machine
-- ---------------------------------------------------------------------------

alter table public.whatsapp_webhook_events
  add column if not exists provider_timestamp timestamptz;
alter table public.whatsapp_webhook_events
  add column if not exists error_code text;
alter table public.whatsapp_webhook_events
  add column if not exists error_title text;

-- Pure monotonic transition rule. Stronger provider evidence wins regardless
-- of callback arrival order: read > delivered > failed > sent > accepted.
-- In particular, a post-send failure can supersede `sent`, while confirmed
-- delivery/read remains stronger than a contradictory failure callback.
create or replace function public.whatsapp_status_rank(p_status text)
returns integer
language sql
immutable
set search_path = public, pg_temp
as $$
  select case p_status
    when 'read' then 6
    when 'delivered' then 5
    when 'failed' then 4
    when 'sent' then 3
    when 'accepted' then 2
    when 'unknown' then 1
    else 0
  end;
$$;

create or replace function public.whatsapp_next_status(
  p_current text,
  p_incoming text
)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case
    when public.whatsapp_status_rank(p_incoming) > public.whatsapp_status_rank(p_current)
      then p_incoming
    else p_current
  end;
$$;

revoke all on function public.whatsapp_status_rank(text) from public, anon, authenticated;

revoke all on function public.whatsapp_next_status(text, text) from public, anon, authenticated;

-- Lock the delivery row before folding persisted provider events. This is the
-- serialization point that prevents concurrent sent/delivered callbacks from
-- writing from stale snapshots. Also attaches early/orphaned events.
create or replace function public.reconcile_whatsapp_delivery_status(
  p_delivery_id uuid
)
returns public.whatsapp_deliveries
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_delivery public.whatsapp_deliveries;
  v_event record;
  v_status text;
  v_error_code text;
  v_error_title text;
  v_provider_timestamp timestamptz;
begin
  select * into v_delivery
  from public.whatsapp_deliveries
  where id = p_delivery_id
  for update;
  if not found then
    return null;
  end if;

  if v_delivery.provider_message_id is not null then
    update public.whatsapp_webhook_events
    set delivery_id = v_delivery.id
    where delivery_id is null
      and provider_message_id = v_delivery.provider_message_id;
  end if;

  v_status := v_delivery.status;
  v_error_code := v_delivery.provider_error_code;
  v_error_title := v_delivery.provider_error_title;
  v_provider_timestamp := v_delivery.provider_timestamp;

  for v_event in
    select status, error_code, error_title, provider_timestamp
    from public.whatsapp_webhook_events
    where delivery_id = v_delivery.id
    order by received_at, event_key
  loop
    v_status := public.whatsapp_next_status(v_status, v_event.status);
    if v_status = 'failed' and v_event.status = 'failed' then
      v_error_code := coalesce(v_event.error_code, v_error_code);
      v_error_title := coalesce(v_event.error_title, v_error_title);
    elsif v_status in ('delivered', 'read') then
      v_error_code := null;
      v_error_title := null;
    end if;
    if v_event.provider_timestamp is not null then
      v_provider_timestamp := case
        when v_provider_timestamp is null then v_event.provider_timestamp
        else greatest(v_provider_timestamp, v_event.provider_timestamp)
      end;
    end if;
  end loop;

  update public.whatsapp_deliveries
  set status = v_status,
      provider_error_code = v_error_code,
      provider_error_title = v_error_title,
      provider_timestamp = v_provider_timestamp,
      updated_at = now()
  where id = v_delivery.id
  returning * into v_delivery;
  return v_delivery;
end;
$$;

revoke all on function public.reconcile_whatsapp_delivery_status(uuid)
  from public, anon, authenticated;
grant execute on function public.reconcile_whatsapp_delivery_status(uuid)
  to service_role;

create or replace function public.record_whatsapp_webhook(
  p_event_key text,
  p_provider_message_id text,
  p_status text,
  p_provider_timestamp timestamptz,
  p_error_code text default null,
  p_error_title text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_delivery public.whatsapp_deliveries;
  v_event_delivery_id uuid;
  v_next text;
begin
  if p_status not in ('sent', 'delivered', 'read', 'failed') then
    perform public.rpc_error('VALIDATION', 'Unsupported WhatsApp status.');
  end if;
  if char_length(coalesce(p_event_key, '')) not between 1 and 220 then
    perform public.rpc_error('VALIDATION', 'Invalid webhook event key.');
  end if;

  -- Serialize per provider ID, including the window before the send route has
  -- committed its provider message ID. Then lock the delivery row before
  -- reading or folding status; concurrent callbacks cannot write stale state.
  perform pg_advisory_xact_lock(hashtextextended(p_provider_message_id, 0));
  select * into v_delivery
  from public.whatsapp_deliveries
  where provider_message_id = p_provider_message_id
  for update;

  if not found then
    -- The send result has not committed its provider ID yet. Persist the
    -- event now; record_whatsapp_delivery_result will reconcile it under the
    -- same advisory lock immediately after saving the provider ID.
    insert into public.whatsapp_webhook_events (
      event_key, provider_message_id, status, provider_timestamp,
      error_code, error_title
    ) values (
      p_event_key, p_provider_message_id, p_status, p_provider_timestamp,
      p_error_code, p_error_title
    )
    on conflict (event_key) do nothing;
    select delivery_id into v_event_delivery_id
    from public.whatsapp_webhook_events
    where event_key = p_event_key;
    return v_event_delivery_id;
  end if;

  insert into public.whatsapp_webhook_events (
    event_key, provider_message_id, delivery_id, status, provider_timestamp,
    error_code, error_title
  ) values (
    p_event_key, p_provider_message_id, v_delivery.id, p_status,
    p_provider_timestamp, p_error_code, p_error_title
  )
  on conflict (event_key) do nothing
  returning delivery_id into v_event_delivery_id;

  if v_event_delivery_id is null then
    -- Already recorded. If it was inserted while this provider ID was still
    -- unknown, attach it now and reconcile rather than leaving it orphaned.
    select delivery_id into v_event_delivery_id
    from public.whatsapp_webhook_events
    where event_key = p_event_key;
    if v_event_delivery_id is null then
      update public.whatsapp_webhook_events
      set delivery_id = v_delivery.id
      where event_key = p_event_key and delivery_id is null;
      v_delivery := public.reconcile_whatsapp_delivery_status(v_delivery.id);
      return v_delivery.id;
    end if;
    return v_event_delivery_id;
  end if;

  v_next := public.whatsapp_next_status(v_delivery.status, p_status);
  update public.whatsapp_deliveries
  set status = v_next,
      provider_error_code = case
        when v_next = 'failed' and p_status = 'failed' then coalesce(p_error_code, provider_error_code)
        when v_next in ('delivered', 'read') then null
        else provider_error_code
      end,
      provider_error_title = case
        when v_next = 'failed' and p_status = 'failed' then coalesce(p_error_title, provider_error_title)
        when v_next in ('delivered', 'read') then null
        else provider_error_title
      end,
      provider_timestamp = case
        when p_provider_timestamp is null then provider_timestamp
        when provider_timestamp is null then p_provider_timestamp
        else greatest(provider_timestamp, p_provider_timestamp)
      end,
      updated_at = now()
  where id = v_delivery.id;

  return v_delivery.id;
end;
$$;

revoke all on function public.record_whatsapp_webhook(text, text, text, timestamptz, text, text)
  from public, anon, authenticated;
grant execute on function public.record_whatsapp_webhook(text, text, text, timestamptz, text, text)
  to service_role;

create or replace function public.record_whatsapp_delivery_result(
  p_delivery_id uuid,
  p_attempt_id uuid,
  p_status text,
  p_provider_message_id text default null,
  p_error_code text default null,
  p_error_title text default null
)
returns public.whatsapp_deliveries
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller public.profiles;
  v_delivery public.whatsapp_deliveries;
begin
  v_caller := public.require_caller();
  perform public.require_role(v_caller, 'admin');
  if p_status not in ('accepted', 'failed', 'unknown') then
    perform public.rpc_error('VALIDATION', 'Unsupported delivery outcome.');
  end if;

  -- Use the same provider-message lock as the webhook path. This closes the
  -- race where an early callback is inserted just after reconciliation sees
  -- no events and just before this transaction commits.
  if p_provider_message_id is not null then
    perform pg_advisory_xact_lock(hashtextextended(p_provider_message_id, 0));
  end if;

  select * into v_delivery
  from public.whatsapp_deliveries
  where id = p_delivery_id
    and send_token = p_attempt_id
    and requested_by = v_caller.id
    and status in ('sending', 'sent', 'delivered', 'read')
  for update;
  if not found then
    perform public.rpc_error('CONFLICT', 'This delivery attempt is no longer active.');
  end if;
  perform public.assert_order_visible(v_caller, v_delivery.order_id);

  update public.whatsapp_deliveries
  set status = public.whatsapp_next_status(v_delivery.status, p_status),
      provider_message_id = coalesce(p_provider_message_id, provider_message_id),
      provider_error_code = case
        when p_status = 'failed' and public.whatsapp_next_status(v_delivery.status, p_status) = 'failed'
          then p_error_code
        when public.whatsapp_next_status(v_delivery.status, p_status) in ('delivered', 'read')
          then null
        else provider_error_code
      end,
      provider_error_title = case
        when p_status = 'failed' and public.whatsapp_next_status(v_delivery.status, p_status) = 'failed'
          then p_error_title
        when public.whatsapp_next_status(v_delivery.status, p_status) in ('delivered', 'read')
          then null
        else provider_error_title
      end,
      updated_at = now()
  where id = v_delivery.id
  returning * into v_delivery;

  -- A status callback can arrive before the API result saves the provider ID.
  -- Attach and fold those events now, rather than leaving them orphaned.
  v_delivery := public.reconcile_whatsapp_delivery_status(v_delivery.id);
  return v_delivery;
end;
$$;

revoke all on function public.record_whatsapp_delivery_result(uuid, uuid, text, text, text, text)
  from public, anon;
grant execute on function public.record_whatsapp_delivery_result(uuid, uuid, text, text, text, text)
  to authenticated;

-- Retry an explicitly failed delivery as a fresh provider attempt. Old
-- callbacks remain auditable by their provider ID but must not attach to or
-- alter the new attempt's state.
create or replace function public.claim_whatsapp_delivery(
  p_notification_id uuid,
  p_order_id uuid,
  p_recipient_phone text,
  p_template_name text,
  p_template_language text,
  p_message_text text,
  p_idempotency_key text,
  p_attempt_id uuid
)
returns public.whatsapp_deliveries
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller public.profiles;
  v_order public.orders;
  v_notification public.notifications;
  v_delivery public.whatsapp_deliveries;
begin
  v_caller := public.require_caller();
  perform public.require_role(v_caller, 'admin');
  v_order := public.assert_order_visible(v_caller, p_order_id);

  select * into v_notification
  from public.notifications
  where id = p_notification_id and order_id = v_order.id;
  if not found then
    perform public.rpc_error('NOT_FOUND', 'Notification not found.');
  end if;
  if v_notification.type not in ('customer_job_done', 'technician_assigned') then
    perform public.rpc_error('VALIDATION', 'This notification cannot be sent externally.');
  end if;
  if p_recipient_phone ~ '^\+601200000' then
    perform public.rpc_error('VALIDATION', 'Synthetic demo numbers cannot be sent WhatsApp messages.');
  end if;
  if p_recipient_phone !~ '^\+[1-9][0-9]{7,14}$' then
    perform public.rpc_error('VALIDATION', 'Recipient must be a normalized E.164 number.');
  end if;
  if char_length(p_idempotency_key) < 10 or p_attempt_id is null then
    perform public.rpc_error('VALIDATION', 'Invalid delivery key.');
  end if;

  insert into public.whatsapp_deliveries (
    notification_id, order_id, recipient_phone, template_name,
    template_language, message_text, idempotency_key, send_token, requested_by
  ) values (
    p_notification_id, p_order_id, p_recipient_phone, p_template_name,
    p_template_language, p_message_text, p_idempotency_key, p_attempt_id, v_caller.id
  )
  on conflict (idempotency_key) do nothing
  returning * into v_delivery;

  if v_delivery.id is null then
    select * into v_delivery
    from public.whatsapp_deliveries
    where idempotency_key = p_idempotency_key
    for update;
    if v_delivery.status <> 'failed' then
      return v_delivery;
    end if;

    -- Detach previous-attempt callbacks before clearing its provider ID.
    update public.whatsapp_webhook_events
    set delivery_id = null
    where delivery_id = v_delivery.id;

    update public.whatsapp_deliveries
    set status = 'sending',
        send_token = p_attempt_id,
        provider_message_id = null,
        provider_error_code = null,
        provider_error_title = null,
        provider_timestamp = null,
        requested_by = v_caller.id,
        requested_at = now(),
        updated_at = now()
    where id = v_delivery.id
    returning * into v_delivery;
  end if;

  return v_delivery;
end;
$$;

revoke all on function public.claim_whatsapp_delivery(uuid, uuid, text, text, text, text, text, uuid)
  from public, anon;
grant execute on function public.claim_whatsapp_delivery(uuid, uuid, text, text, text, text, text, uuid)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Delivery destinations are admin-only; managers read safe status metadata
-- ---------------------------------------------------------------------------

-- A technician's private contact must not become manager-readable merely
-- because an admin attempted a send. Lock the base table to admins and expose
-- only a minimal, explicitly scoped delivery-status projection to managers.
revoke all on table public.whatsapp_deliveries from public, anon, authenticated;
grant select on table public.whatsapp_deliveries to authenticated;
grant select, insert, update, delete on table public.whatsapp_deliveries to service_role;

drop policy if exists whatsapp_deliveries_select_scope on public.whatsapp_deliveries;
create policy whatsapp_deliveries_select_scope on public.whatsapp_deliveries
  for select to authenticated
  using (
    public.auth_role() = 'admin'
    and public.order_in_scope(order_id)
  );

-- The manager-safe projection intentionally omits provider diagnostics, which
-- may echo a destination number. CREATE OR REPLACE cannot change a return type.
drop function if exists public.list_whatsapp_deliveries(uuid);
create function public.list_whatsapp_deliveries(p_order_id uuid)
returns table (
  id uuid,
  notification_id uuid,
  order_id uuid,
  template_name text,
  status text,
  requested_at timestamptz,
  updated_at timestamptz
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller public.profiles;
  v_order public.orders;
begin
  v_caller := public.require_caller();
  if v_caller.role not in ('admin', 'manager') then
    perform public.rpc_error('FORBIDDEN', 'Delivery status is restricted.');
  end if;
  v_order := public.assert_order_visible(v_caller, p_order_id);
  return query
    select
      d.id,
      d.notification_id,
      d.order_id,
      d.template_name,
      d.status,
      -- Provider error text can echo the destination phone number and is
      -- intentionally admin-only diagnostics. Managers receive status only.
      d.requested_at,
      d.updated_at
    from public.whatsapp_deliveries d
    where d.order_id = v_order.id
    order by d.requested_at desc;
end;
$$;

revoke all on function public.list_whatsapp_deliveries(uuid) from public, anon;
grant execute on function public.list_whatsapp_deliveries(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Supervisor assessments: browser roles read only, server role writes
-- ---------------------------------------------------------------------------

-- The prior function was executable by managers and could be called directly
-- with forged prose/hash pairs. Remove it rather than leaving a parallel write
-- path, and discard derived cache rows created under that trust boundary.
drop function if exists public.save_supervisor_assessment(
  uuid, text, text, text, text, text, text, jsonb, jsonb
);
delete from public.supervisor_assessments;

create or replace function public.save_supervisor_assessment_service(
  p_order_id uuid,
  p_evidence_hash text,
  p_prompt_version text,
  p_mode text,
  p_source text,
  p_model_id text,
  p_summary text,
  p_explanations jsonb,
  p_review_checks jsonb,
  p_requested_by uuid
)
returns public.supervisor_assessments
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_requester public.profiles;
  v_order public.orders;
  v_assessment public.supervisor_assessments;
begin
  select * into v_requester
  from public.profiles
  where id = p_requested_by and role = 'manager' and active = true;
  if not found then
    perform public.rpc_error('FORBIDDEN', 'A valid manager requester is required.');
  end if;
  select * into v_order from public.orders where id = p_order_id;
  if not found then
    perform public.rpc_error('NOT_FOUND', 'Order not found.');
  end if;
  if not public.profile_in_branch_scope(v_requester, v_order.branch_id) then
    perform public.rpc_error('FORBIDDEN', 'That order is outside the manager scope.');
  end if;
  if not exists (select 1 from public.service_completions where order_id = v_order.id) then
    perform public.rpc_error('VALIDATION', 'A completion is required before assessment.');
  end if;
  if char_length(btrim(p_prompt_version)) not between 1 and 40 then
    perform public.rpc_error('VALIDATION', 'Invalid prompt version.');
  end if;
  if p_evidence_hash !~ '^[a-f0-9]{64}$' then
    perform public.rpc_error('VALIDATION', 'Invalid evidence hash.');
  end if;
  if p_mode not in ('ai', 'system_fallback') then
    perform public.rpc_error('VALIDATION', 'Invalid supervisor mode.');
  end if;
  if p_source not in ('Amazon Bedrock', 'Deterministic rules') then
    perform public.rpc_error('VALIDATION', 'Invalid supervisor source.');
  end if;
  if char_length(p_summary) not between 1 and 600 then
    perform public.rpc_error('VALIDATION', 'Invalid supervisor summary.');
  end if;
  if jsonb_typeof(p_explanations) <> 'array' or jsonb_typeof(p_review_checks) <> 'array' then
    perform public.rpc_error('VALIDATION', 'Invalid supervisor payload.');
  end if;

  insert into public.supervisor_assessments (
    order_id, evidence_hash, prompt_version, mode, source, model_id,
    summary, explanations, review_checks, requested_by
  ) values (
    v_order.id, p_evidence_hash, p_prompt_version, p_mode, p_source, p_model_id,
    p_summary, p_explanations, p_review_checks, v_requester.id
  )
  on conflict (order_id, evidence_hash, prompt_version) do update
    set mode = excluded.mode,
        source = excluded.source,
        model_id = excluded.model_id,
        summary = excluded.summary,
        explanations = excluded.explanations,
        review_checks = excluded.review_checks,
        requested_by = excluded.requested_by,
        created_at = now()
  returning * into v_assessment;
  return v_assessment;
end;
$$;

revoke all on function public.save_supervisor_assessment_service(
  uuid, text, text, text, text, text, text, jsonb, jsonb, uuid
) from public, anon, authenticated;
grant execute on function public.save_supervisor_assessment_service(
  uuid, text, text, text, text, text, text, jsonb, jsonb, uuid
) to service_role;

-- Defence in depth: even if a future function grant regresses, managers have
-- no direct table write policy. Reassert the read-only table privileges.
revoke insert, update, delete on table public.supervisor_assessments
  from public, anon, authenticated;