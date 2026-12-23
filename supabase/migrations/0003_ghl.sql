-- GHL sources: appointments (calendar events), dialer calls, users.

create table if not exists public.ghl_users (
  ghl_user_id text primary key,
  name text,
  email text,
  updated_at timestamptz not null default now()
);

create table if not exists public.ghl_appointments (
  ghl_event_id text primary key,
  contact_id text,
  calendar_id text not null,
  calendar_name text,
  group_id text,
  kind text not null check (kind in ('discovery','consultation','followup','other')),
  status text,                     -- new, confirmed, showed, noshow, cancelled, invalid
  assigned_user_id text,
  start_time timestamptz not null,
  date_added timestamptz,
  date_updated timestamptz,
  deleted boolean not null default false,
  synced_at timestamptz not null default now()
);
create index if not exists ghl_appt_kind_start_idx on public.ghl_appointments (kind, start_time);
create index if not exists ghl_appt_kind_added_idx on public.ghl_appointments (kind, date_added);
create index if not exists ghl_appt_contact_idx on public.ghl_appointments (contact_id);

create table if not exists public.ghl_calls (
  ghl_record_id text primary key,
  contact_id text,
  direction text,                  -- inbound / outbound
  duration_seconds integer,
  to_number text,
  from_number text,
  outcome text,
  disposition text,
  call_date date,                  -- the dialer only gives a date, not a time
  created_at timestamptz
);
create index if not exists ghl_calls_dir_date_idx on public.ghl_calls (direction, call_date);
create index if not exists ghl_calls_to_idx on public.ghl_calls (to_number);

alter table public.ghl_users        enable row level security;
alter table public.ghl_appointments enable row level security;
alter table public.ghl_calls        enable row level security;
