-- Dashboard logins. Accounts are created only with the local script (scripts/create-user.mjs); there is no sign-up.
create table if not exists public.dashboard_users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  password_hash text not null,
  failed_count int not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now()
);
alter table public.dashboard_users enable row level security; -- no policies: only the service key can read it
