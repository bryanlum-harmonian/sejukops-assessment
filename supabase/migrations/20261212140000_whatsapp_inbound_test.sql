-- Interviewer-initiated WhatsApp service-reply test.
--
-- This is deliberately separate from customer_job_done notifications and
-- chargeable Job Done template delivery. A short-lived, single-use code lets an
-- interviewer message the business number first. After a correctly coded
-- inbound message from an approved, phone-addressable sender, SejukOps may
-- send one free-form reply to that same verified sender.
--
-- Inbound payloads are matched in memory. Only code/session metadata and the
-- sender identity required for the reply are persisted; ordinary message
-- content is not retained. No order, review, completion or payment row changes.

create table if not exists public.whatsapp_test_sessions (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[A-Z0-9]{6,10}$'),
  status text not null default 'waiting' check (
    status in (
      'waiting', 'received', 'sending', 'accepted', 'sent', 'delivered',
      'read', 'failed', 'unknown', 'unsupported', 'expired'
    )
  ),
  sender_wa_id text check (sender_wa_id is null or sender_wa_id ~ '^[0-9]{8,15}$'),
  sender_user_id text check (
    sender_user_id is null or char_length(sender_user_id) between 1 and 128
  ),
  inbound_message_id text unique,
  inbound_provider_timestamp timestamptz,
  received_at timestamptz,
  reply_provider_message_id text unique,
  reply_status text check (
    reply_status is null or reply_status in (
      'accepted', 'sent', 'delivered', 'read', 'failed', 'unknown'
    )
  ),
  reply_error_code text,
  reply_error_title text,
  replied_at timestamptz,
  provider_timestamp timestamptz,
  requested_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  updated_at timestamptz not null default now(),
  constraint whatsapp_test_session_expiry_ck check (
    expires_at > created_at and expires_at <= created_at + interval '1 hour'
  )
);

create index if not exists whatsapp_test_sessions_requested_idx
  on public.whatsapp_test_sessions (requested_by, created_at desc);
create index if not exists whatsapp_test_sessions_code_active_idx
  on public.whatsapp_test_sessions (code, expires_at)
  where status = 'waiting';
create index if not exists whatsapp_test_sessions_reply_provider_idx
  on public.whatsapp_test_sessions (reply_provider_message_id)
  where reply_provider_message_id is not null;

alter table public.whatsapp_test_sessions enable row level security;
revoke all on table public.whatsapp_test_sessions from public, anon, authenticated;
grant select on table public.whatsapp_test_sessions to authenticated;
grant select, insert, update, delete on table public.whatsapp_test_sessions to service_role;

drop policy if exists whatsapp_test_sessions_select_admin on public.whatsapp_test_sessions;
create policy whatsapp_test_sessions_select_admin on public.whatsapp_test_sessions
  for select to authenticated
  using (public.auth_role() = 'admin');

-- Expiry is explicit and idempotent. A process that dies after claiming a
-- reply is marked unknown, never automatically retried: Meta may have
-- accepted it. Only an admin may refresh this view.
create or replace function public.expire_whatsapp_test_sessions()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_count integer := 0;
  v_rows integer := 0;
begin
  if auth.uid() is null or public.auth_role() <> 'admin' then
    perform public.rpc_error('FORBIDDEN', 'Only admins can refresh WhatsApp tests.');
  end if;

  update public.whatsapp_test_sessions
  set status = 'expired', updated_at = now()
  where status = 'waiting' and expires_at <= now();
  get diagnostics v_rows = row_count;
  v_count := v_count + v_rows;

  update public.whatsapp_test_sessions
  set status = 'unknown',
      reply_status = 'unknown',
      reply_error_code = 'OUTCOME_UNKNOWN',
      reply_error_title = 'The send outcome is unknown. Do not retry blindly; check Meta or delivery status first.',
      updated_at = now()
  where status = 'sending'
    and updated_at < now() - interval '1 minute';
  get diagnostics v_rows = row_count;
  v_count := v_count + v_rows;
  return v_count;
end;
$$;

revoke all on function public.expire_whatsapp_test_sessions()
  from public, anon;
grant execute on function public.expire_whatsapp_test_sessions()
  to authenticated;

-- Admin creates a session through the authenticated RPC. The server route
-- generates the code and expiry; the browser cannot choose the sender or text.
create or replace function public.create_whatsapp_test_session(
  p_code text,
  p_expires_at timestamptz
)
returns public.whatsapp_test_sessions
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_session public.whatsapp_test_sessions;
begin
  if auth.uid() is null or public.auth_role() <> 'admin' then
    perform public.rpc_error('FORBIDDEN', 'Only admins can create WhatsApp tests.');
  end if;
  if p_code is null or p_code !~ '^[A-Z0-9]{6,10}$' then
    perform public.rpc_error('VALIDATION', 'Invalid WhatsApp test code.');
  end if;
  if p_expires_at is null
     or p_expires_at <= now()
     or p_expires_at > now() + interval '1 hour' then
    perform public.rpc_error('VALIDATION', 'Invalid WhatsApp test expiry.');
  end if;

  insert into public.whatsapp_test_sessions (code, expires_at, requested_by)
  values (p_code, p_expires_at, auth.uid())
  returning * into v_session;
  return v_session;
end;
$$;

revoke all on function public.create_whatsapp_test_session(text, timestamptz)
  from public, anon;
grant execute on function public.create_whatsapp_test_session(text, timestamptz)
  to authenticated;

-- Match a verified inbound test-code message to a waiting session. Called
-- only by the signed webhook route through service role. Ordinary message
-- content is never passed to or retained by this function.
create or replace function public.record_whatsapp_inbound_test(
  p_provider_message_id text,
  p_code text,
  p_sender_wa_id text,
  p_sender_user_id text,
  p_provider_timestamp timestamptz,
  p_reply_allowed boolean,
  p_unsupported_reason text default null
)
returns public.whatsapp_test_sessions
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_existing public.whatsapp_test_sessions;
  v_session public.whatsapp_test_sessions;
  v_status text;
begin
  if char_length(coalesce(p_provider_message_id, '')) not between 1 and 220
     or p_code is null or p_code !~ '^[A-Z0-9]{6,10}$' then
    perform public.rpc_error('VALIDATION', 'Invalid inbound WhatsApp test.');
  end if;
  if p_sender_wa_id is not null and p_sender_wa_id !~ '^[0-9]{8,15}$' then
    perform public.rpc_error('VALIDATION', 'Invalid inbound WhatsApp sender.');
  end if;
  if p_sender_user_id is not null
     and char_length(p_sender_user_id) not between 1 and 128 then
    perform public.rpc_error('VALIDATION', 'Invalid inbound WhatsApp user identity.');
  end if;

  -- Serialize concurrent Meta retries for the same provider message ID.
  perform pg_advisory_xact_lock(hashtextextended(p_provider_message_id, 0));

  -- Meta retries are idempotent. Return the original session rather than
  -- violating the unique inbound provider ID or sending a second reply.
  select * into v_existing
  from public.whatsapp_test_sessions
  where inbound_message_id = p_provider_message_id;
  if found then
    return v_existing;
  end if;

  select * into v_session
  from public.whatsapp_test_sessions
  where code = p_code
    and status = 'waiting'
    and expires_at > now()
  for update;

  if not found then
    return null;
  end if;

  v_status := case
    when p_sender_wa_id is null
      or p_sender_wa_id ~ '^601200000'
      or not coalesce(p_reply_allowed, false)
      then 'unsupported'
    else 'received'
  end;

  update public.whatsapp_test_sessions
  set status = v_status,
      sender_wa_id = p_sender_wa_id,
      sender_user_id = p_sender_user_id,
      inbound_message_id = p_provider_message_id,
      inbound_provider_timestamp = p_provider_timestamp,
      received_at = now(),
      reply_error_code = case when v_status = 'unsupported' then 'REPLY_BLOCKED' end,
      reply_error_title = case
        when v_status = 'unsupported'
          then left(coalesce(p_unsupported_reason, 'This sender cannot receive a service reply.'), 180)
        else null
      end,
      updated_at = now()
  where id = v_session.id
  returning * into v_session;

  return v_session;
end;
$$;

revoke all on function public.record_whatsapp_inbound_test(
  text, text, text, text, timestamptz, boolean, text
) from public, anon, authenticated;
grant execute on function public.record_whatsapp_inbound_test(
  text, text, text, text, timestamptz, boolean, text
) to service_role;

-- Atomically claim the one permitted reply. Concurrent webhook deliveries
-- cannot both call Meta: only the first transition from received -> sending
-- receives a row. The customer-service window is derived from Meta's inbound
-- provider timestamp, never from a browser or the session creation time.
create or replace function public.claim_whatsapp_test_reply(p_session_id uuid)
returns public.whatsapp_test_sessions
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_session public.whatsapp_test_sessions;
begin
  select * into v_session
  from public.whatsapp_test_sessions
  where id = p_session_id
  for update;
  if not found or v_session.status <> 'received' then
    return null;
  end if;

  -- A stale/future provider timestamp is terminal: never call Meta and never
  -- leave the admin UI implying that a reply is still pending.
  if v_session.sender_wa_id is null
     or v_session.sender_wa_id ~ '^601200000'
     or v_session.inbound_provider_timestamp is null
     or v_session.inbound_provider_timestamp < now() - interval '24 hours'
     or v_session.inbound_provider_timestamp > now() + interval '5 minutes'
     or v_session.reply_provider_message_id is not null then
    update public.whatsapp_test_sessions
    set status = case
          when inbound_provider_timestamp < now() - interval '24 hours'
            then 'expired'
          else 'unsupported'
        end,
        reply_status = case
          when inbound_provider_timestamp < now() - interval '24 hours'
            then null
          else 'failed'
        end,
        reply_error_code = 'SERVICE_WINDOW_CLOSED',
        reply_error_title = case
          when inbound_provider_timestamp < now() - interval '24 hours'
            then 'The 24-hour WhatsApp service window has closed.'
          else 'The inbound provider timestamp is not eligible for a service reply.'
        end,
        updated_at = now()
    where id = v_session.id
    returning * into v_session;
    return v_session;
  end if;

  update public.whatsapp_test_sessions
  set status = 'sending', updated_at = now()
  where id = v_session.id and status = 'received'
  returning * into v_session;
  return v_session;
end;
$$;

revoke all on function public.claim_whatsapp_test_reply(uuid)
  from public, anon, authenticated;
grant execute on function public.claim_whatsapp_test_reply(uuid)
  to service_role;

-- Persist the synchronous provider result and fold in any status callback
-- that won the race before the provider message ID was saved.
create or replace function public.record_whatsapp_test_reply_result(
  p_session_id uuid,
  p_status text,
  p_provider_message_id text,
  p_error_code text,
  p_error_title text
)
returns public.whatsapp_test_sessions
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_session public.whatsapp_test_sessions;
  v_event record;
  v_next text;
  v_error_code text;
  v_error_title text;
  v_provider_timestamp timestamptz;
begin
  if p_status not in ('accepted', 'failed', 'unknown') then
    perform public.rpc_error('VALIDATION', 'Unsupported WhatsApp test outcome.');
  end if;

  if p_provider_message_id is not null then
    perform pg_advisory_xact_lock(hashtextextended(p_provider_message_id, 0));
  end if;
  select * into v_session
  from public.whatsapp_test_sessions
  where id = p_session_id
  for update;
  if not found or v_session.status <> 'sending' then
    return v_session;
  end if;

  v_next := p_status;
  v_error_code := p_error_code;
  v_error_title := left(p_error_title, 180);
  v_provider_timestamp := null;

  if p_status = 'accepted' and p_provider_message_id is not null then
    for v_event in
      select status, error_code, error_title, provider_timestamp
      from public.whatsapp_webhook_events
      where provider_message_id = p_provider_message_id
      order by received_at, event_key
    loop
      v_next := public.whatsapp_next_status(v_next, v_event.status);
      if v_next = 'failed' and v_event.status = 'failed' then
        v_error_code := coalesce(v_event.error_code, v_error_code);
        v_error_title := left(coalesce(v_event.error_title, v_error_title), 180);
      elsif v_next in ('delivered', 'read') then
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
  end if;

  update public.whatsapp_test_sessions
  set status = v_next,
      reply_status = v_next,
      reply_provider_message_id = p_provider_message_id,
      reply_error_code = v_error_code,
      reply_error_title = v_error_title,
      provider_timestamp = v_provider_timestamp,
      replied_at = now(),
      updated_at = now()
  where id = v_session.id
  returning * into v_session;
  return v_session;
end;
$$;

revoke all on function public.record_whatsapp_test_reply_result(uuid, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.record_whatsapp_test_reply_result(uuid, text, text, text, text)
  to service_role;

-- Fold delivery callbacks into the test session. The update is monotonic and
-- idempotent; ordinary Job Done provider IDs simply match no test session.
create or replace function public.record_whatsapp_test_status(
  p_provider_message_id text,
  p_status text,
  p_provider_timestamp timestamptz,
  p_error_code text,
  p_error_title text
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_session public.whatsapp_test_sessions;
  v_next text;
begin
  if p_status not in ('sent', 'delivered', 'read', 'failed') then
    return null;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_provider_message_id, 0));
  select * into v_session
  from public.whatsapp_test_sessions
  where reply_provider_message_id = p_provider_message_id
  for update;
  if not found then
    return null;
  end if;

  v_next := public.whatsapp_next_status(v_session.reply_status, p_status);
  update public.whatsapp_test_sessions
  set status = v_next,
      reply_status = v_next,
      reply_error_code = case
        when v_next = 'failed' and p_status = 'failed'
          then coalesce(p_error_code, reply_error_code)
        when v_next in ('delivered', 'read') then null
        else reply_error_code
      end,
      reply_error_title = case
        when v_next = 'failed' and p_status = 'failed'
          then left(coalesce(p_error_title, reply_error_title), 180)
        when v_next in ('delivered', 'read') then null
        else reply_error_title
      end,
      provider_timestamp = case
        when p_provider_timestamp is null then provider_timestamp
        when provider_timestamp is null then p_provider_timestamp
        else greatest(provider_timestamp, p_provider_timestamp)
      end,
      updated_at = now()
  where id = v_session.id;
  return v_session.id;
end;
$$;

revoke all on function public.record_whatsapp_test_status(text, text, timestamptz, text, text)
  from public, anon, authenticated;
grant execute on function public.record_whatsapp_test_status(text, text, timestamptz, text, text)
  to service_role;