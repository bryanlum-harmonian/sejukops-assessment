-- SejukOps canonical schema
-- Money is stored as integer sen. Workflow mutations go through transaction RPCs
-- defined in later migrations; direct browser writes to these tables are denied.

create extension if not exists pgcrypto;

-- ---------- Enums ----------
do $$ begin
  create type public.user_role as enum ('admin', 'technician', 'manager');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.order_status as enum ('new', 'assigned', 'in_progress', 'job_done', 'reviewed', 'closed');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.notification_status as enum ('draft_ready', 'unread', 'read', 'opened');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.attachment_purpose as enum ('evidence', 'receipt');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.notification_type as enum ('customer_job_done', 'manager_job_done', 'technician_assigned');
exception when duplicate_object then null; end $$;

-- ---------- Tables ----------
create table if not exists public.branches (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 120),
  role public.user_role not null,
  branch_id uuid references public.branches (id),
  all_branches boolean not null default false,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint profiles_scope_ck check (
    (all_branches and branch_id is null) or (not all_branches and branch_id is not null)
  )
);

create table if not exists public.service_types (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create sequence if not exists public.order_no_seq start with 1234 increment by 1;

create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  order_no text not null unique default ('ORDER' || lpad(nextval('public.order_no_seq')::text, 4, '0')),
  branch_id uuid not null references public.branches (id),
  customer_name text not null check (char_length(customer_name) between 1 and 120),
  customer_phone text not null check (char_length(customer_phone) between 7 and 20),
  service_address text not null check (char_length(service_address) between 1 and 500),
  problem_description text not null check (char_length(problem_description) between 1 and 2000),
  service_type_id uuid not null references public.service_types (id),
  quoted_price_sen bigint not null check (quoted_price_sen >= 0),
  assigned_technician_id uuid references public.profiles (id),
  admin_notes text check (admin_notes is null or char_length(admin_notes) <= 2000),
  status public.order_status not null default 'new',
  scheduled_at timestamptz,
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version integer not null default 1 check (version > 0)
);

create table if not exists public.service_completions (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references public.orders (id),
  technician_id uuid not null references public.profiles (id),
  work_done text not null check (char_length(work_done) between 1 and 4000),
  extra_charges_sen bigint not null check (extra_charges_sen >= 0),
  final_amount_sen bigint not null check (final_amount_sen >= 0),
  remarks text check (remarks is null or char_length(remarks) <= 2000),
  completed_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table if not exists public.job_attachments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders (id),
  object_path text not null unique,
  file_name text not null check (char_length(file_name) between 1 and 255),
  mime_type text not null check (mime_type in (
    'image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm', 'application/pdf'
  )),
  size_bytes bigint not null check (size_bytes > 0),
  purpose public.attachment_purpose not null default 'evidence',
  uploaded_by uuid not null references public.profiles (id),
  uploaded_at timestamptz not null default now()
);

create table if not exists public.reviews (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references public.orders (id),
  reviewed_by uuid not null references public.profiles (id),
  review_notes text check (review_notes is null or char_length(review_notes) <= 2000),
  reviewed_at timestamptz not null default now(),
  closed_by uuid references public.profiles (id),
  closed_at timestamptz,
  constraint reviews_close_ck check (
    (closed_by is null and closed_at is null) or (closed_by is not null and closed_at is not null)
  )
);

create table if not exists public.order_events (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders (id),
  event_type text not null,
  from_status public.order_status,
  to_status public.order_status,
  actor_id uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  metadata jsonb not null default '{}'::jsonb,
  constraint order_events_metadata_minimal_ck check (char_length(metadata::text) <= 2000)
);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders (id),
  type public.notification_type not null,
  recipient_user_id uuid references public.profiles (id),
  recipient_phone text,
  message_text text not null check (char_length(message_text) between 1 and 2000),
  status public.notification_status not null,
  created_at timestamptz not null default now(),
  opened_at timestamptz,
  read_at timestamptz
);

-- Completion notifications are idempotent. Customer drafts have no user
-- recipient (one per order); manager alerts are one per manager recipient.
create unique index if not exists notifications_completion_unique
  on public.notifications (
    order_id,
    type,
    (coalesce(recipient_user_id, '00000000-0000-0000-0000-000000000000'::uuid))
  )
  where type in ('customer_job_done', 'manager_job_done');

create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references public.orders (id),
  amount_sen bigint not null check (amount_sen > 0),
  method text not null check (method in ('cash', 'bank_transfer', 'card', 'e_wallet', 'other')),
  receipt_attachment_id uuid references public.job_attachments (id),
  recorded_by uuid not null references public.profiles (id),
  recorded_at timestamptz not null default now()
);

create table if not exists public.review_flags (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders (id),
  rule_code text not null check (rule_code in ('PRICE_VARIANCE', 'NO_PHOTO')),
  severity text not null check (severity in ('info', 'warning')),
  explanation text not null check (char_length(explanation) between 1 and 500),
  state text not null default 'open' check (state in ('open', 'acknowledged')),
  created_at timestamptz not null default now(),
  acknowledged_by uuid references public.profiles (id),
  acknowledged_at timestamptz,
  constraint review_flags_ack_ck check (
    (state = 'open' and acknowledged_by is null and acknowledged_at is null)
    or (state = 'acknowledged' and acknowledged_by is not null and acknowledged_at is not null)
  )
);

create unique index if not exists review_flags_order_rule_unique
  on public.review_flags (order_id, rule_code);

-- ---------- Indexes for scoped queues and metrics ----------
create index if not exists orders_branch_status_idx on public.orders (branch_id, status);
create index if not exists orders_assigned_status_idx on public.orders (assigned_technician_id, status);
create index if not exists orders_scheduled_idx on public.orders (scheduled_at);
create index if not exists orders_created_idx on public.orders (created_at desc);
create index if not exists completions_technician_completed_idx
  on public.service_completions (technician_id, completed_at);
create index if not exists completions_completed_idx
  on public.service_completions (completed_at);
create index if not exists attachments_order_idx on public.job_attachments (order_id);
create index if not exists events_order_created_idx on public.order_events (order_id, created_at);
create index if not exists notifications_recipient_idx
  on public.notifications (recipient_user_id, status, created_at desc);
create index if not exists reviews_order_idx on public.reviews (order_id);

-- ---------- updated_at touch ----------
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists orders_touch_updated_at on public.orders;
create trigger orders_touch_updated_at
  before update on public.orders
  for each row execute function public.touch_updated_at();

drop trigger if exists profiles_touch_updated_at on public.profiles;
create trigger profiles_touch_updated_at
  before update on public.profiles
  for each row execute function public.touch_updated_at();

-- ---------- Private storage bucket (idempotent) ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'job-evidence',
  'job-evidence',
  false,
  20971520,
  array['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm', 'application/pdf']
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- ---------- Grants: no anonymous table access ----------
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
revoke all on all functions in schema public from anon;

grant usage on schema public to authenticated;
grant select on public.branches, public.service_types to authenticated;
grant select on public.profiles, public.orders, public.service_completions,
  public.job_attachments, public.reviews, public.order_events,
  public.notifications, public.payments, public.review_flags to authenticated;
grant usage on sequence public.order_no_seq to authenticated;
-- Profiles may update only their own display name; role/scope remain
-- immutable via the prevent_profile_escalation trigger.
grant update (display_name) on public.profiles to authenticated;