-- Opt-in Meta WhatsApp Cloud API delivery and persisted AI supervisor reviews.
--
-- Core completion/assignment transactions never call external providers.
-- Browser roles can read scoped audit rows but cannot mutate delivery or AI
-- assessment records. Webhook writes are service-role only after signature
-- verification in the Node route. Deterministic review_flags remain owned by
-- complete_order and are never modified by model output.

create table if not exists public.whatsapp_deliveries (
  id uuid primary key default gen_random_uuid(),
  notification_id uuid not null references public.notifications (id) on delete cascade,
  order_id uuid not null references public.orders (id) on delete cascade,
  recipient_phone text not null,
  template_name text not null check (char_length(template_name) between 1 and 120),
  template_language text not null check (char_length(template_language) between 2 and 20),
  message_text text not null check (char_length(message_text) between 1 and 2000),
  status text not null default 'sending' check (
    status in ('sending', 'accepted', 'sent', 'delivered', 'read', 'failed', 'unknown')
  ),
  idempotency_key text not null unique check (char_length(idempotency_key) between 1 and 180),
  send_token uuid not null default gen_random_uuid(),
  provider_message_id text unique,
  provider_error_code text,
  provider_error_title text,
  requested_by uuid not null references public.profiles (id),
  requested_at timestamptz not null default now(),
  provider_timestamp timestamptz,
  updated_at timestamptz not null default now(),
  constraint whatsapp_delivery_recipient_not_synthetic_ck check (
    recipient_phone !~ '^\+601200000'
  )
);

create index if not exists whatsapp_deliveries_order_idx
  on public.whatsapp_deliveries (order_id, requested_at desc);
create index if not exists whatsapp_deliveries_notification_idx
  on public.whatsapp_deliveries (notification_id, requested_at desc);

alter table public.whatsapp_deliveries enable row level security;
revoke all on table public.whatsapp_deliveries from public, anon, authenticated;
grant select on table public.whatsapp_deliveries to authenticated;
grant select, insert, update, delete on table public.whatsapp_deliveries to service_role;

drop policy if exists whatsapp_deliveries_select_scope on public.whatsapp_deliveries;
create policy whatsapp_deliveries_select_scope on public.whatsapp_deliveries
  for select to authenticated
  using (
    public.auth_role() in ('admin', 'manager')
    and public.order_in_scope(order_id)
  );

-- Webhook payload IDs are deduplicated durably. Do not retain raw payloads or
-- customer message content in this table.
create table if not exists public.whatsapp_webhook_events (
  event_key text primary key check (char_length(event_key) between 1 and 220),
  provider_message_id text,
  delivery_id uuid references public.whatsapp_deliveries (id) on delete set null,
  status text not null,
  received_at timestamptz not null default now()
);
alter table public.whatsapp_webhook_events enable row level security;
revoke all on table public.whatsapp_webhook_events from public, anon, authenticated;
grant select, insert, update, delete on table public.whatsapp_webhook_events to service_role;

create table if not exists public.supervisor_assessments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders (id) on delete cascade,
  evidence_hash text not null check (evidence_hash ~ '^[a-f0-9]{64}$'),
  prompt_version text not null check (char_length(prompt_version) between 1 and 40),
  mode text not null check (mode in ('ai', 'system_fallback')),
  source text not null check (source in ('Amazon Bedrock', 'Deterministic rules')),
  model_id text,
  summary text not null check (char_length(summary) between 1 and 600),
  explanations jsonb not null default '[]'::jsonb
    check (jsonb_typeof(explanations) = 'array'),
  review_checks jsonb not null default '[]'::jsonb
    check (jsonb_typeof(review_checks) = 'array'),
  requested_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  unique (order_id, evidence_hash, prompt_version)
);

create index if not exists supervisor_assessments_order_idx
  on public.supervisor_assessments (order_id, created_at desc);
alter table public.supervisor_assessments enable row level security;
revoke all on table public.supervisor_assessments from public, anon, authenticated;
grant select on table public.supervisor_assessments to authenticated;
grant select, insert, update, delete on table public.supervisor_assessments to service_role;

drop policy if exists supervisor_assessments_select_scope on public.supervisor_assessments;
create policy supervisor_assessments_select_scope on public.supervisor_assessments
  for select to authenticated
  using (
    public.auth_role() = 'manager'
    and public.order_in_scope(order_id)
  );

-- Claim a send atomically. The unique idempotency key prevents double sends
-- from concurrent admin clicks. Only an explicit failed delivery may be
-- retried. Unknown outcomes require provider-side investigation, and
-- accepted/sent/delivered/read are terminal for sending purposes.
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
    update public.whatsapp_deliveries
    set status = 'sending',
        send_token = p_attempt_id,
        provider_error_code = null,
        provider_error_title = null,
        requested_by = v_caller.id,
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

-- Resolve the recipient server-side for an admin-visible notification. The
-- technician contact table otherwise remains inaccessible to browser roles.
create or replace function public.resolve_whatsapp_recipient(
  p_notification_id uuid,
  p_order_id uuid
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller public.profiles;
  v_order public.orders;
  v_notification public.notifications;
  v_recipient text;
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

  if v_notification.type = 'customer_job_done' then
    v_recipient := v_order.customer_phone;
  elsif v_notification.type = 'technician_assigned' then
    if v_order.assigned_technician_id is null
       or v_notification.recipient_user_id is distinct from v_order.assigned_technician_id then
      perform public.rpc_error('CONFLICT', 'The assignment notification is stale.');
    end if;
    select tc.contact_phone into v_recipient
    from public.technician_contacts tc
    where tc.technician_id = v_order.assigned_technician_id;
    if v_recipient is null then
      perform public.rpc_error('VALIDATION', 'The assigned technician has no contact phone.');
    end if;
  else
    perform public.rpc_error('VALIDATION', 'This notification cannot be sent externally.');
  end if;

  return v_recipient;
end;
$$;

revoke all on function public.resolve_whatsapp_recipient(uuid, uuid) from public, anon;
grant execute on function public.resolve_whatsapp_recipient(uuid, uuid) to authenticated;

-- Persist the provider outcome for the admin who owns the active send token.
-- Keeping this separate from the claim prevents browser-side table writes.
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

  select * into v_delivery
  from public.whatsapp_deliveries
  where id = p_delivery_id
    and send_token = p_attempt_id
    and requested_by = v_caller.id
    and status = 'sending'
  for update;
  if not found then
    perform public.rpc_error('CONFLICT', 'This delivery attempt is no longer active.');
  end if;
  perform public.assert_order_visible(v_caller, v_delivery.order_id);

  update public.whatsapp_deliveries
  set status = p_status,
      provider_message_id = p_provider_message_id,
      provider_error_code = p_error_code,
      provider_error_title = p_error_title,
      updated_at = now()
  where id = v_delivery.id
  returning * into v_delivery;
  return v_delivery;
end;
$$;

revoke all on function public.record_whatsapp_delivery_result(uuid, uuid, text, text, text, text)
  from public, anon;
grant execute on function public.record_whatsapp_delivery_result(uuid, uuid, text, text, text, text)
  to authenticated;

-- Record a verified webhook status. Called only by service_role after the
-- route has verified X-Hub-Signature-256. Status order is monotonic; late
-- callbacks never downgrade delivered/read to sent.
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
  v_rank integer;
  v_current_rank integer;
  v_delivery_id uuid;
begin
  if p_status not in ('sent', 'delivered', 'read', 'failed') then
    perform public.rpc_error('VALIDATION', 'Unsupported WhatsApp status.');
  end if;
  if exists (select 1 from public.whatsapp_webhook_events where event_key = p_event_key) then
    select delivery_id into v_delivery_id
    from public.whatsapp_webhook_events where event_key = p_event_key;
    return v_delivery_id;
  end if;

  select * into v_delivery
  from public.whatsapp_deliveries
  where provider_message_id = p_provider_message_id;
  if not found then
    insert into public.whatsapp_webhook_events (
      event_key, provider_message_id, status
    ) values (p_event_key, p_provider_message_id, p_status);
    return null;
  end if;

  v_rank := case p_status when 'failed' then 1 when 'sent' then 2 when 'delivered' then 3 when 'read' then 4 else 0 end;
  v_current_rank := case v_delivery.status when 'failed' then 1 when 'sent' then 2 when 'delivered' then 3 when 'read' then 4 else 0 end;

  update public.whatsapp_deliveries
  set status = case
        when v_delivery.status in ('sent', 'delivered', 'read', 'failed') then v_delivery.status
        when p_status = 'failed' then 'failed'
        when v_rank > v_current_rank then p_status
        else status
      end,
      provider_error_code = case
        when p_status = 'failed'
         and v_delivery.status not in ('sent', 'delivered', 'read', 'failed')
        then p_error_code else provider_error_code
      end,
      provider_error_title = case
        when p_status = 'failed'
         and v_delivery.status not in ('sent', 'delivered', 'read', 'failed')
        then p_error_title else provider_error_title
      end,
      provider_timestamp = case
        when v_delivery.status in ('sent', 'delivered', 'read', 'failed') then provider_timestamp
        when v_rank >= v_current_rank then p_provider_timestamp
        else provider_timestamp
      end,
      updated_at = now()
  where id = v_delivery.id
  returning * into v_delivery;

  insert into public.whatsapp_webhook_events (
    event_key, provider_message_id, delivery_id, status
  ) values (p_event_key, p_provider_message_id, v_delivery.id, p_status);

  return v_delivery.id;
end;
$$;

revoke all on function public.record_whatsapp_webhook(text, text, text, timestamptz, text, text)
  from public, anon, authenticated;
grant execute on function public.record_whatsapp_webhook(text, text, text, timestamptz, text, text)
  to service_role;

-- Persist only server-validated supervisor output. The route may insert; no
-- browser write grant exists. Evidence is recomputed server-side before reuse.
create or replace function public.save_supervisor_assessment(
  p_order_id uuid,
  p_evidence_hash text,
  p_prompt_version text,
  p_mode text,
  p_source text,
  p_model_id text,
  p_summary text,
  p_explanations jsonb,
  p_review_checks jsonb
)
returns public.supervisor_assessments
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller public.profiles;
  v_order public.orders;
  v_assessment public.supervisor_assessments;
begin
  v_caller := public.require_caller();
  perform public.require_role(v_caller, 'manager');
  v_order := public.assert_order_visible(v_caller, p_order_id);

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
    p_summary, p_explanations, p_review_checks, v_caller.id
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

revoke all on function public.save_supervisor_assessment(uuid, text, text, text, text, text, text, jsonb, jsonb)
  from public, anon;
grant execute on function public.save_supervisor_assessment(uuid, text, text, text, text, text, text, jsonb, jsonb)
  to authenticated;