-- Additive multi-member review metadata. Existing business membership and financial tables remain intact.
alter table public.expense_intake
  add column if not exists reviewed_by uuid references auth.users(id),
  add column if not exists payment_app text,
  add column if not exists reviewed_data jsonb not null default '{}'::jsonb;

create table if not exists public.business_invitations (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  token_hash text not null unique,
  role text not null default 'partner' check (role = 'partner'),
  created_by uuid not null references auth.users(id),
  expires_at timestamptz not null,
  accepted_by uuid references auth.users(id),
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists business_invitations_business_idx on public.business_invitations (business_id, created_at desc);
alter table public.business_invitations enable row level security;
drop policy if exists "owners list business invitations" on public.business_invitations;
drop policy if exists "members list business invitations" on public.business_invitations;
create policy "members list business invitations" on public.business_invitations
  for select using (public.is_member(business_id));

create or replace function public.create_business_invitation(p_business uuid, p_token_hash text, p_expires_at timestamptz)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if not public.is_member(p_business) then
    raise exception 'Only active business partners can invite members';
  end if;
  if p_expires_at <= now() or p_expires_at > now() + interval '14 days' then raise exception 'Invalid invitation expiry'; end if;
  -- Serialize seat checks for this business to avoid simultaneous invites overbooking.
  perform 1 from businesses where id = p_business for update;
  if (select count(*) from business_members where business_id = p_business and is_active) >= 3 then
    raise exception 'This business already has three active members';
  end if;
  insert into business_invitations(business_id, token_hash, created_by, expires_at)
  values (p_business, p_token_hash, auth.uid(), p_expires_at) returning id into v_id;
  return v_id;
end $$;

create or replace function public.accept_business_invitation(p_token_hash text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_business uuid; v_expiry timestamptz;
begin
  if auth.uid() is null then raise exception 'Sign in to accept this invitation'; end if;
  select business_id, expires_at into v_business, v_expiry
    from business_invitations
    where token_hash = p_token_hash and accepted_at is null and revoked_at is null
    for update;
  if v_business is null or v_expiry <= now() then raise exception 'Invitation is invalid or expired'; end if;
  if exists (select 1 from business_members where business_id = v_business and user_id = auth.uid() and is_active) then
    raise exception 'You are already a member of this business';
  end if;
  -- Serialize all acceptance attempts for a workspace before enforcing the seat cap.
  perform 1 from businesses where id = v_business for update;
  if (select count(*) from business_members where business_id = v_business and is_active) >= 3 then
    raise exception 'This business already has three active members';
  end if;
  insert into business_members(business_id, user_id, role)
  values (v_business, auth.uid(), 'partner');
  update business_invitations set accepted_by = auth.uid(), accepted_at = now()
  where token_hash = p_token_hash;
  return v_business;
end $$;

revoke all on function public.create_business_invitation(uuid,text,timestamptz) from public, anon;
grant execute on function public.create_business_invitation(uuid,text,timestamptz) to authenticated;
revoke all on function public.accept_business_invitation(text) from public, anon;
grant execute on function public.accept_business_invitation(text) to authenticated;

-- Bound the count check against concurrent invite claims by locking the business row.
-- The invitation row is already locked above, while all members of the same business
-- serialize on this business row before checking the 3-seat limit.

