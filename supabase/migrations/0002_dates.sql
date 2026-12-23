-- Close date fields are plain dates (no time), so store them as date. Add event_date for 10/11/12 ("Date").
alter table public.activities
  alter column date_booked type date using date_booked::date,
  alter column date_of_call type date using date_of_call::date,
  add column if not exists event_date date;
create index if not exists activities_type_event_idx on public.activities (type_code, event_date);
