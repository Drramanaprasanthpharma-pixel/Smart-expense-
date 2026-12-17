-- Payment scanner (served at /scanner) shares this project's accounts and businesses.
-- A scanner "room" is a business; a room member is an active business_members row.
-- Only new, scanner-prefixed objects are created: nothing existing is replaced or altered.
-- Safe to run more than once.

create table if not exists public.scanner_entries (
  uid           uuid primary key default gen_random_uuid(),
  business_id   uuid not null references public.businesses (id) on delete cascade,
  doc_id        text not null check (char_length(doc_id) <= 80),
  added_by      uuid default auth.uid() references auth.users (id) on delete set null,
  added_at      timestamptz not null default now(),
  amount        numeric(14, 2) not null check (amount > 0),
  reference_key text check (reference_key is null or reference_key = upper(reference_key)),
  data          jsonb not null default '{}'::jsonb,
  constraint scanner_entries_doc_key unique (business_id, doc_id),
  -- the stored amount must match the amount shown in the app
  constraint scanner_entries_amount_matches
    check (data ? 'amount' and abs(amount - (data ->> 'amount')::numeric) < 0.005)
);
create unique index if not exists scanner_entries_ref_key
  on public.scanner_entries (business_id, reference_key) where reference_key is not null;
create index if not exists scanner_entries_added_idx
  on public.scanner_entries (business_id, added_at desc);

-- One tiny counter per business. Phones watch it to know when to refresh.
create table if not exists public.scanner_sync (
  business_id uuid primary key references public.businesses (id) on delete cascade,
  rev         bigint not null default 0
);

create or replace function public.scanner_is_owner(b uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.business_members
                 where business_id = b and user_id = auth.uid() and role = 'owner' and is_active);
$$;

create or replace function public.scanner_bump_rev()
returns trigger language plpgsql security definer set search_path = public as $$
declare b uuid := coalesce(new.business_id, old.business_id);
begin
  insert into public.scanner_sync (business_id, rev) values (b, 1)
  on conflict (business_id) do update set rev = public.scanner_sync.rev + 1;
  return null;
end;
$$;

drop trigger if exists scanner_entries_bump on public.scanner_entries;
create trigger scanner_entries_bump
  after insert or update or delete on public.scanner_entries
  for each row execute function public.scanner_bump_rev();

drop trigger if exists scanner_members_bump on public.business_members;
create trigger scanner_members_bump
  after insert or update or delete on public.business_members
  for each row execute function public.scanner_bump_rev();

alter table public.scanner_entries enable row level security;
alter table public.scanner_sync    enable row level security;

drop policy if exists scanner_entries_select on public.scanner_entries;
create policy scanner_entries_select on public.scanner_entries
  for select to authenticated using (public.is_member(business_id));

drop policy if exists scanner_entries_insert on public.scanner_entries;
create policy scanner_entries_insert on public.scanner_entries
  for insert to authenticated
  with check (public.is_member(business_id) and added_by = auth.uid());

-- you can remove your own payments; a business owner can remove anyone's
drop policy if exists scanner_entries_delete on public.scanner_entries;
create policy scanner_entries_delete on public.scanner_entries
  for delete to authenticated
  using (public.is_member(business_id)
         and (added_by = auth.uid() or public.scanner_is_owner(business_id)));

drop policy if exists scanner_sync_select on public.scanner_sync;
create policy scanner_sync_select on public.scanner_sync
  for select to authenticated using (public.is_member(business_id));

revoke all on public.scanner_entries, public.scanner_sync from anon;
revoke all on public.scanner_entries, public.scanner_sync from authenticated;
grant select, insert, delete on public.scanner_entries to authenticated;
grant select on public.scanner_sync to authenticated;
revoke all on function public.scanner_is_owner(uuid) from public, anon;
grant execute on function public.scanner_is_owner(uuid) to authenticated;

-- Live updates (phones also re-check every ~20 s and when the app is reopened).
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin
      alter publication supabase_realtime add table public.scanner_sync;
    exception when duplicate_object then null;
    end;
  end if;
end $$;

-- Screenshots reuse the existing private "screenshots" bucket and its
-- <business_id>/<file> policies from 0002 / 0005. Nothing to add here.
