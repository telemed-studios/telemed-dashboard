-- GHL is the main source for history. Contacts carry call outcomes, opportunities carry offers, contracts and deals.

create table if not exists public.ghl_contacts (
  contact_id text primary key,
  name text,
  email text,
  phone text,
  source text,
  assigned_to text,
  date_added timestamptz,
  appointment_outcome text,      -- Closed, Showed - Didn't Close, Showed - FUP Booked, No Showed, Cancelled, Rescheduled
  who_closed text,
  setter_text text,
  close_lead_id text,
  synced_at timestamptz not null default now()
);
create index if not exists ghl_contacts_added_idx on public.ghl_contacts (date_added);
create index if not exists ghl_contacts_outcome_idx on public.ghl_contacts (appointment_outcome) where appointment_outcome is not null;

create table if not exists public.ghl_opportunities (
  opp_id text primary key,
  contact_id text,
  pipeline_id text,
  stage_id text,
  stage_name text,
  status text,                   -- open, won, lost, abandoned
  monetary_value numeric(14,2),
  assigned_to text,
  created_at timestamptz,
  stage_changed_at timestamptz,
  status_changed_at timestamptz,
  synced_at timestamptz not null default now()
);
create index if not exists ghl_opps_stage_idx on public.ghl_opportunities (stage_name, stage_changed_at);
create index if not exists ghl_opps_created_idx on public.ghl_opportunities (created_at);
create index if not exists ghl_opps_contact_idx on public.ghl_opportunities (contact_id);

alter table public.ghl_contacts      enable row level security;
alter table public.ghl_opportunities enable row level security;
