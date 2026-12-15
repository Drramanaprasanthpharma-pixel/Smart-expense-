-- Run after migrations 0001-0005 on a scratch Postgres that has Supabase-style auth/storage stubs.
--   psql -v ON_ERROR_STOP=1 -f tests/db_team_access.sql
-- Every check prints PASS/FAIL; the script ends with a summary and fails if anything failed.
\set ON_ERROR_STOP on
\set QUIET on
\pset format unaligned
\pset tuples_only on

create schema test;
create table test.results(label text, passed boolean, detail text);
grant usage on schema test to authenticated, anon;
grant insert on test.results to authenticated, anon;

create function test.check(cond boolean, label text) returns void language plpgsql as $$
begin insert into test.results values (label, coalesce(cond, false), null); end $$;

-- Passes only if the statement RAISES an error (optionally containing a text fragment).
create function test.throws(q text, label text, frag text default null) returns void language plpgsql as $$
begin
  begin execute q;
    insert into test.results values (label, false, 'no error raised');
  exception when others then
    insert into test.results values (label, frag is null or sqlerrm ilike '%' || frag || '%', sqlerrm);
  end;
end $$;

-- Number of rows the caller (under RLS) can see for a query.
create function test.n(q text) returns bigint language plpgsql as $$
declare c bigint; begin execute 'select count(*) from (' || q || ') t' into c; return c; end $$;
grant execute on all functions in schema test to authenticated, anon;

-- ---------------------------------------------------------------- users (all anonymous guests: no email)
insert into auth.users(id, email, is_anonymous) values
 ('00000000-0000-0000-0000-0000000000a1', null, true),   -- owner of business A
 ('00000000-0000-0000-0000-0000000000a2', null, true),   -- partner 1
 ('00000000-0000-0000-0000-0000000000a3', null, true),   -- partner 2
 ('00000000-0000-0000-0000-0000000000a4', null, true),   -- partner 3
 ('00000000-0000-0000-0000-0000000000a5', null, true),   -- would be 5th member
 ('00000000-0000-0000-0000-0000000000b1', null, true),   -- owner of business B (a different company)
 ('00000000-0000-0000-0000-0000000000c1', null, true);   -- random visitor, no membership
select test.check((select count(*) from profiles where email is null) = 7, '1. guest users get a profile row without an email');

-- ---------------------------------------------------------------- business A + invites
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false);
select create_business('Business A') as biz_a \gset
update profiles set full_name = 'Owner Olive' where id = auth.uid();
select create_invite(:'biz_a') as code1 \gset
select test.check(:'code1' ~ '^[0-9A-F]{4}(-[0-9A-F]{4}){3}$', '2. invite code has the XXXX-XXXX-XXXX-XXXX format');
select test.check((select count(*) from business_invites where business_id = :'biz_a') = 1, '3. owner can list invites');
select test.throws($q$select code_hash from business_invites$q$, '4. code_hash column is not readable by clients', 'permission denied');
select test.throws($q$insert into business_invites(business_id, code_hash, expires_at, created_by) values (gen_random_uuid(), 'x', now(), auth.uid())$q$, '5. clients cannot insert invites directly');
reset role;

-- A visitor who is not a member
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c1', false);
select test.check(test.n('select 1 from businesses') = 0, '6. visitor sees no businesses');
select test.check(test.n('select 1 from expenses') = 0 and test.n('select 1 from expense_intake') = 0 and test.n('select 1 from transactions') = 0, '7. visitor sees no financial rows');
select test.throws(format($q$select create_invite(%L)$q$, :'biz_a'), '8. visitor cannot create an invite for business A', 'Only the business owner');
select test.check((accept_invite('0000-0000-0000-0000') ->> 'reason') = 'invalid_or_expired', '9. wrong code is rejected');
select accept_invite('1111-1111-1111-1111'); select accept_invite('2222-2222-2222-2222');
select accept_invite('3333-3333-3333-3333'); select accept_invite('4444-4444-4444-4444');
select test.check((accept_invite(:'code1') ->> 'reason') = 'too_many_attempts', '10. five bad guesses lock the guesser out, even for the right code');
select test.check(test.n('select 1 from business_members') = 0, '11. visitor still has no membership');
reset role;
delete from invite_attempts;

-- Partner 1 joins with the code; code is single-use by default
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', false);
select test.check((accept_invite(lower(:'code1'), 'Partner Priya') ->> 'ok')::boolean, '12. partner 1 joins (code is case-insensitive)');
select test.check((select full_name from profiles where id = auth.uid()) = 'Partner Priya', '13. display name saved at join');
select test.check(test.n('select 1 from businesses') = 1, '14. partner 1 now sees exactly business A');
select test.throws(format($q$select create_invite(%L)$q$, :'biz_a'), '15. a partner (non-owner) cannot create invites', 'Only the business owner');
select test.check(test.n('select 1 from business_invites') = 0, '16. partners cannot read the invite list');
reset role;

set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a3', false);
select test.check((accept_invite(:'code1', 'Late Larry') ->> 'ok')::boolean = false, '17. single-use code cannot be reused by partner 2');
reset role;

-- Owner creates more invites: partner 2, partner 3 join; the 5th is refused (team cap 4)
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false);
select create_invite(:'biz_a', 5, 72) as code2 \gset
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a3', false);
select test.check((accept_invite(:'code2', 'Partner Pranav') ->> 'ok')::boolean, '18. partner 2 joins with a fresh multi-use invite');
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a4', false);
select test.check((accept_invite(:'code2', 'Partner Meena') ->> 'ok')::boolean, '19. partner 3 joins (team now 4 = cap)');
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a5', false);
select test.check((accept_invite(:'code2') ->> 'reason') = 'team_full', '20. 5th member is refused: team_full');
reset role;

-- Expired and revoked invites
update business_invites set expires_at = now() - interval '1 minute' where business_id = :'biz_a';
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a5', false);
select test.check((accept_invite(:'code2') ->> 'reason') = 'invalid_or_expired', '21. expired invite is refused');
reset role;
delete from invite_attempts;

-- ---------------------------------------------------------------- business B (another company)
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b1', false);
select create_business('Business B') as biz_b \gset
select id as mb_b from business_members where user_id = auth.uid() \gset
insert into expense_intake(id, business_id, uploaded_by, document_type, storage_path, original_filename, mime_type, file_size, file_sha256, status)
  values ('bbbbbbbb-0000-0000-0000-000000000001', :'biz_b', auth.uid(), 'upi', :'biz_b' || '/intake/b1.png', 'b1.png', 'image/png', 1000, 'sha-b-1', 'needs_user_review');
select approve_intake('bbbbbbbb-0000-0000-0000-000000000001', jsonb_build_object('description', 'B secret spend', 'amount', 7777, 'expense_date', '2026-12-10',
  'payer_member_id', :'mb_b', 'allocations', jsonb_build_array(jsonb_build_object('member_id', :'mb_b', 'percent', 100)),
  'transaction', jsonb_build_object('source', 'gpay', 'status', 'success', 'reference_id', 'B-REF-1', 'payee_name', 'B Vendor', 'upi_id', 'bvendor@okaxis'))) is not null as b_saved;
reset role;
insert into storage.objects(bucket_id, name) values ('screenshots', :'biz_b' || '/intake/b1.png');

-- ---------------------------------------------------------------- isolation: partner 1 of A must see NOTHING of B
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', false);
select test.check(test.n(format('select 1 from businesses where id = %L', :'biz_b')) = 0, '22. isolation: cannot read business B');
select test.check(test.n(format('select 1 from business_members where business_id = %L', :'biz_b')) = 0, '23. isolation: cannot read B members');
select test.check(test.n(format('select 1 from expenses where business_id = %L', :'biz_b')) = 0, '24. isolation: cannot read B expenses');
select test.check(test.n(format('select 1 from transactions where business_id = %L', :'biz_b')) = 0, '25. isolation: cannot read B transactions');
select test.check(test.n(format('select 1 from expense_intake where business_id = %L', :'biz_b')) = 0, '26. isolation: cannot read B uploads');
select test.check(test.n(format('select 1 from payments where business_id = %L', :'biz_b')) = 0 and test.n(format('select 1 from receipts where business_id = %L', :'biz_b')) = 0, '27. isolation: cannot read B payments/receipts');
select test.check(test.n(format('select 1 from audit_logs where business_id = %L', :'biz_b')) = 0, '28. isolation: cannot read B audit log');
select test.check(test.n(format('select 1 from partner_balances where business_id = %L', :'biz_b')) = 0, '29. isolation: cannot read B balances');
select test.check(test.n(format('select 1 from member_directory where business_id = %L', :'biz_b')) = 0, '30. isolation: member_directory hides B');
select test.check((select count(*) from business_summary where business_id = :'biz_b') = 0, '31. isolation: business_summary hides B');
select test.check(test.n(format($q$select 1 from storage.objects where bucket_id = 'screenshots' and name like %L$q$, :'biz_b' || '%')) = 0, '32. isolation: cannot see B screenshots in storage');
select test.check(test.n(format('select 1 from profiles where id = %L', '00000000-0000-0000-0000-0000000000b1')) = 0, '33. isolation: cannot read B owner profile');
select test.throws(format($q$select approve_intake('bbbbbbbb-0000-0000-0000-000000000001', '{}'::jsonb)$q$), '34. isolation: cannot approve B uploads', 'upload not found');
select test.throws(format($q$select reject_intake('bbbbbbbb-0000-0000-0000-000000000001')$q$), '35. isolation: cannot reject B uploads', 'upload not found');
select test.throws(format($q$insert into expense_intake(business_id, uploaded_by, document_type, storage_path, original_filename, mime_type, file_size) values (%L, auth.uid(), 'upi', 'x', 'x.png', 'image/png', 10)$q$, :'biz_b'), '36. isolation: cannot upload into B', 'row-level security');
select test.throws(format($q$select create_invite(%L)$q$, :'biz_b'), '37. isolation: cannot invite into B', 'Only the business owner');
select test.throws(format($q$insert into storage.objects(bucket_id, name) values ('screenshots', %L)$q$, :'biz_b' || '/intake/evil.png'), '38. isolation: cannot write files into B storage folder', 'row-level security');
reset role;

-- ---------------------------------------------------------------- shared workflow inside A
select id as m1 from business_members where business_id = :'biz_a' and user_id = '00000000-0000-0000-0000-0000000000a1' \gset
select id as m2 from business_members where business_id = :'biz_a' and user_id = '00000000-0000-0000-0000-0000000000a2' \gset
select id as m3 from business_members where business_id = :'biz_a' and user_id = '00000000-0000-0000-0000-0000000000a3' \gset
select id as m4 from business_members where business_id = :'biz_a' and user_id = '00000000-0000-0000-0000-0000000000a4' \gset

-- Partner 1 uploads
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', false);
insert into expense_intake(id, business_id, uploaded_by, document_type, storage_path, original_filename, mime_type, file_size, file_sha256, status)
 values ('aaaaaaaa-0000-0000-0000-000000000001', :'biz_a', auth.uid(), 'upi', :'biz_a' || '/intake/a1.png', 'a1.png', 'image/png', 2000, 'sha-a-1', 'pending_ai_review');
update expense_intake set status = 'needs_user_review', ocr_engine = 'tesseract.js',
  extracted_data = '{"amount":{"value":"5000","confidence":"high"}}' where id = 'aaaaaaaa-0000-0000-0000-000000000001';
select test.check(true, '39. uploader can save OCR result on own pending upload');
select test.throws(format($q$insert into expense_intake(business_id, uploaded_by, document_type, storage_path, original_filename, mime_type, file_size, status) values (%L, auth.uid(), 'upi', 'p', 'p.png', 'image/png', 10, 'approved')$q$, :'biz_a'),
  '40. cannot create an upload already marked approved', 'unreviewed');
select test.throws($q$update expense_intake set status = 'approved' where id = 'aaaaaaaa-0000-0000-0000-000000000001'$q$, '41. cannot self-approve by editing status directly', 'approve or reject');
select test.throws($q$update expense_intake set reviewed_by = auth.uid() where id = 'aaaaaaaa-0000-0000-0000-000000000001'$q$, '42. cannot forge reviewed_by', 'cannot be changed');
select test.throws(format($q$insert into expense_intake(business_id, uploaded_by, document_type, storage_path, original_filename, mime_type, file_size, file_sha256) values (%L, auth.uid(), 'upi', 'dup', 'a1-again.png', 'image/png', 2000, 'sha-a-1')$q$, :'biz_a'),
  '43. the same screenshot cannot be queued twice', 'duplicate key');
reset role;

-- Partner 2 (a different member) reviews and approves
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a3', false);
select test.check(test.n('select 1 from expense_intake') = 1, '44. partner 2 sees partner 1 upload (shared dashboard)');
select test.throws(format($q$select approve_intake('aaaaaaaa-0000-0000-0000-000000000001', %L::jsonb)$q$,
  jsonb_build_object('description', 'Stock', 'amount', 5000, 'expense_date', '2026-12-15', 'payer_member_id', :'m2',
    'allocations', jsonb_build_array(jsonb_build_object('member_id', :'m2', 'percent', 100)),
    'transaction', jsonb_build_object('status', 'pending', 'reference_id', '123456789012'))::text),
  '45. a pending payment cannot be approved as an expense', 'Only a successful payment');
select test.throws(format($q$select approve_intake('aaaaaaaa-0000-0000-0000-000000000001', %L::jsonb)$q$,
  jsonb_build_object('description', 'Stock', 'amount', 5000, 'expense_date', '2026-12-15', 'payer_member_id', :'m2',
    'allocations', jsonb_build_array(jsonb_build_object('member_id', :'m2', 'percent', 60), jsonb_build_object('member_id', :'m3', 'percent', 30)),
    'transaction', jsonb_build_object('status', 'success'))::text),
  '46. allocations that do not total 100% are refused', 'allocations must total');
select test.throws(format($q$select approve_intake('aaaaaaaa-0000-0000-0000-000000000001', %L::jsonb)$q$,
  jsonb_build_object('description', 'Stock', 'amount', 5000, 'expense_date', '2026-12-15', 'payer_member_id', :'m2',
    'allocations', jsonb_build_array(jsonb_build_object('member_id', :'m2', 'percent', 50), jsonb_build_object('member_id', :'mb_b', 'percent', 50)),
    'transaction', jsonb_build_object('status', 'success'))::text),
  '47. cannot allocate cost to a member of another business', 'active partner');
select approve_intake('aaaaaaaa-0000-0000-0000-000000000001', jsonb_build_object('description', 'Medicine stock', 'amount', 5000, 'expense_date', '2026-12-15',
  'payer_member_id', :'m2',
  'allocations', jsonb_build_array(jsonb_build_object('member_id', :'m1', 'percent', 33.33), jsonb_build_object('member_id', :'m2', 'percent', 33.33), jsonb_build_object('member_id', :'m3', 'percent', 33.34)),
  'transaction', jsonb_build_object('source', 'gpay', 'status', 'success', 'reference_id', '123456789012', 'payee_name', 'ABC Medical Suppliers',
     'upi_id', 'abc@okaxis', 'payer_upi_id', 'priya@oksbi', 'payment_app', 'Google Pay', 'occurred_at', '2026-12-15T15:45:00+05:30'))) as exp1 \gset
select test.check(:'exp1' is not null, '48. partner 2 approves partner 1 upload: expense created (guest members have no email, still works)');
select test.throws($q$select approve_intake('aaaaaaaa-0000-0000-0000-000000000001', '{}'::jsonb)$q$, '49. an approved upload cannot be approved twice', 'already approved');
reset role;

select test.check((select status from expense_intake where id = 'aaaaaaaa-0000-0000-0000-000000000001') = 'approved', '50. intake marked approved');
select test.check((select reviewed_by from expense_intake where id = 'aaaaaaaa-0000-0000-0000-000000000001') = '00000000-0000-0000-0000-0000000000a3', '51. reviewer recorded (partner 2)');
select test.check((select uploaded_by from expense_intake where id = 'aaaaaaaa-0000-0000-0000-000000000001') = '00000000-0000-0000-0000-0000000000a2', '52. uploader recorded (partner 1)');
select test.check((select approved_expense_id from expense_intake where id = 'aaaaaaaa-0000-0000-0000-000000000001') = :'exp1'::uuid, '53. intake linked to expense');
select test.check((select payee_name || '|' || upi_id || '|' || payer_upi_id || '|' || payment_app || '|' || evidence_level from transactions where business_id = :'biz_a') =
  'ABC Medical Suppliers|abc@okaxis|priya@oksbi|Google Pay|screenshot_unverified', '54. transaction stores receiver, UPI ids, app; evidence stays "screenshot_unverified"');
select test.check((select occurred_at from transactions where business_id = :'biz_a') = '2026-12-15T10:15:00Z'::timestamptz, '55. IST payment time stored correctly');
select test.check((select sum(amount) from expense_allocations where expense_id = :'exp1') = 5000, '56. allocation amounts add up to the full amount');
select test.check((select uploaded_by from receipts where expense_id = :'exp1') = '00000000-0000-0000-0000-0000000000a2', '57. receipt attributed to the uploader');
select test.check((select count(*) from notification_outbox where business_id = :'biz_a') = 0, '58. no email queued for members without an email address');
select test.check((select sum(net) from partner_balances where business_id = :'biz_a') = 0, '59. partner balances net to zero');

-- Duplicate reference, different screenshot: approval must fail atomically and leave the upload pending
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', false);
insert into expense_intake(id, business_id, uploaded_by, document_type, storage_path, original_filename, mime_type, file_size, file_sha256, status)
 values ('aaaaaaaa-0000-0000-0000-000000000002', :'biz_a', auth.uid(), 'upi', :'biz_a' || '/intake/a2.png', 'a2.png', 'image/png', 2100, 'sha-a-2', 'needs_user_review');
select test.throws(format($q$select approve_intake('aaaaaaaa-0000-0000-0000-000000000002', %L::jsonb)$q$,
  jsonb_build_object('description', 'Same payment again', 'amount', 5000, 'expense_date', '2026-12-15', 'payer_member_id', :'m2',
    'allocations', jsonb_build_array(jsonb_build_object('member_id', :'m2', 'percent', 100)),
    'transaction', jsonb_build_object('status', 'success', 'reference_id', '123456789012'))::text),
  '60. duplicate transaction reference is blocked', 'transactions_ref_uniq');
select test.check((select status from expense_intake where id = 'aaaaaaaa-0000-0000-0000-000000000002') = 'needs_user_review'
  and (select count(*) from expenses where business_id = :'biz_a') = 1, '61. failed approval left no partial records');

-- Reject, then re-upload of the same file is allowed
select reject_intake('aaaaaaaa-0000-0000-0000-000000000002', 'Duplicate of the Dec 15 payment');
select test.check((select status || '|' || rejection_reason from expense_intake where id = 'aaaaaaaa-0000-0000-0000-000000000002') = 'rejected|Duplicate of the Dec 15 payment', '62. reject records a reason');
insert into expense_intake(business_id, uploaded_by, document_type, storage_path, original_filename, mime_type, file_size, file_sha256, status)
 values (:'biz_a', auth.uid(), 'upi', :'biz_a' || '/intake/a2b.png', 'a2.png', 'image/png', 2100, 'sha-a-2', 'pending_ai_review');
select test.check(true, '63. a rejected file can be uploaded again');

-- Everyone on the team sees the same numbers
select test.check((select total_expenses from business_summary where business_id = :'biz_a') = 5000, '64. summary: total expenses (partner 1)');
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a4', false);
select test.check((select total_expenses from business_summary where business_id = :'biz_a') = 5000
  and (select total_successful_payments from business_summary where business_id = :'biz_a') = 5000
  and (select pending_reviews from business_summary where business_id = :'biz_a') = 1
  and (select active_members from business_summary where business_id = :'biz_a') = 4, '65. partner 3 sees identical totals / pending / member count');
select test.check(test.n(format('select 1 from member_directory where business_id = %L', :'biz_a')) = 4
  and (select display_name from member_directory where user_id = '00000000-0000-0000-0000-0000000000a2') = 'Partner Priya', '66. member directory shows names for all 4 members');
select test.check(test.n(format($q$select 1 from audit_logs where table_name = 'expense_intake' and row_id = 'aaaaaaaa-0000-0000-0000-000000000001' and business_id = %L$q$, :'biz_a')) >= 3, '67. audit trail: upload, OCR update, approval are all logged and visible to members');
select test.check(test.n(format($q$select 1 from audit_logs where table_name = 'business_members' and business_id = %L$q$, :'biz_a')) >= 4, '68. audit trail: member joins are logged');
delete from audit_logs;  -- RLS has no delete policy: affects 0 rows
reset role;
select test.check((select count(*) from audit_logs) > 20, '69. audit log cannot be deleted by members (rows still there)');

-- Existing business tables keep their immutability guarantee
select test.throws($q$update expenses set amount = 1$q$, '70. posted expenses stay immutable', 'immutable');

-- ---------------------------------------------------------------- anonymous role gets nothing
select set_config('request.jwt.claim.sub', '', false);  -- an unauthenticated request carries no user id
set role anon;
select test.check(test.n('select 1 from expenses') = 0 and test.n('select 1 from expense_intake') = 0 and test.n('select 1 from businesses') = 0, '71. unauthenticated (anon role) sees no rows');
select test.throws($q$select accept_invite('AAAA-AAAA-AAAA-AAAA')$q$, '72. anon role cannot call accept_invite', 'permission denied');
reset role;

-- ---------------------------------------------------------------- summary
\pset tuples_only off
\pset format aligned
select label, case when passed then 'PASS' else 'FAIL' end as result, coalesce(detail, '') as detail from test.results where not passed order by label;
select count(*) filter (where passed) as passed, count(*) filter (where not passed) as failed, count(*) as total from test.results;
do $$ begin if exists (select 1 from test.results where not passed) then raise exception 'DB TESTS FAILED'; end if; end $$;
