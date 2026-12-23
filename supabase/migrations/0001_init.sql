-- Telemed dashboard: initial schema. Close is the source of truth; GHL data is joined by ghl_contact_id.
-- Server (service role) writes and reads. RLS is on with no policies, so anon/authenticated clients get nothing.

create table if not exists public.crm_users (
  close_user_id text primary key,
  name text,
  email text,
  role text check (role in ('setter','closer','other')) default 'other',
  ghl_user_id text,
  updated_at timestamptz not null default now()
);

create table if not exists public.leads (
  close_lead_id text primary key,
  ghl_contact_id text,
  name text,
  email text,
  phone text,
  status text,
  funnel text,
  application_score text,
  source_utm text,
  setter_user_id text references public.crm_users(close_user_id),
  closer_user_id text references public.crm_users(close_user_id),
  is_test boolean not null default false,
  created_at timestamptz,
  updated_at timestamptz not null default now()
);
create index if not exists leads_ghl_contact_idx on public.leads (ghl_contact_id);

create table if not exists public.activities (
  close_activity_id text primary key,
  close_lead_id text not null references public.leads(close_lead_id) on delete cascade,
  type_code text not null check (type_code in ('01','02','03','04','05','06','07','08','09','10','11','12')),
  activity_type_id text,
  activity_type text,           -- 01: Application Submitted / Partial Submit
  outcome text,                 -- 02, 05, 08, 09 outcomes
  reason text,                  -- 04, 07: No Show / Canceled / Rescheduled
  rescheduled boolean,          -- 03, 06
  offer_made boolean,           -- 08, 09: "Was an offer made?"
  date_booked timestamptz,      -- 03, 06
  date_of_call timestamptz,     -- 03, 05, 06, 08
  contract_type text,           -- 10
  initial_payment numeric(12,2),-- 10, 11
  package_total_fee numeric(12,2), -- 10, 11
  objections text,              -- 12
  setter_user_id text,
  closer_user_id text,
  created_at timestamptz not null,   -- when the activity was logged in Close
  raw jsonb
);
create index if not exists activities_type_created_idx on public.activities (type_code, created_at);
create index if not exists activities_type_call_idx on public.activities (type_code, date_of_call);
create index if not exists activities_lead_idx on public.activities (close_lead_id);

create table if not exists public.calls (
  close_call_id text primary key,
  close_lead_id text references public.leads(close_lead_id) on delete cascade,
  close_user_id text,
  direction text,
  duration_seconds integer,
  created_at timestamptz not null
);
create index if not exists calls_lead_created_idx on public.calls (close_lead_id, created_at);

create table if not exists public.sync_state (
  source text primary key,      -- 'close_leads', 'close_activities', 'close_calls', 'ghl_contacts'
  last_synced_at timestamptz,
  cursor text,
  last_error text,
  updated_at timestamptz not null default now()
);

alter table public.crm_users  enable row level security;
alter table public.leads      enable row level security;
alter table public.activities enable row level security;
alter table public.calls      enable row level security;
alter table public.sync_state enable row level security;
