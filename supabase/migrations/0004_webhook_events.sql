-- Raw webhook deliveries: dedupe (unique per source and event id), audit trail, and error list for repairs.
create table if not exists public.webhook_events (
  source text not null check (source in ('close','ghl')),
  event_id text not null,
  type text,
  payload jsonb,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  error text,
  primary key (source, event_id)
);
create index if not exists webhook_events_received_idx on public.webhook_events (received_at);
create index if not exists webhook_events_error_idx on public.webhook_events (source) where error is not null;
alter table public.webhook_events enable row level security;
