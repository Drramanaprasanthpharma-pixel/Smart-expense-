-- Auto-recording of payment proofs. Run on a scratch Postgres with Supabase-style auth/storage stubs after
-- applying every migration in supabase/migrations (alphabetical order):
--   psql -v ON_ERROR_STOP=1 -f tests/db_auto_record.sql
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
create function test.throws(q text, label text, frag text default null) returns void language plpgsql as $$
begin
  begin execute q; insert into test.results values (label, false, 'no error raised');
  exception when others then insert into test.results values (label, frag is null or sqlerrm ilike '%' || frag || '%', sqlerrm); end;
end $$;
create function test.n(q text) returns bigint language plpgsql as $$ declare c bigint; begin execute 'select count(*) from (' || q || ') t' into c; return c; end $$;

-- A reliable proof, overridable per test. Dates are relative to today (India time).
create function test.good(over jsonb default '{}'::jsonb) returns jsonb language sql as $$
  select jsonb_build_object('amount', 5000, 'amountCandidates', jsonb_build_array(5000), 'status', 'success', 'source', 'gpay',
    'referenceId', '123456789012', 'upiId', 'abc@okaxis', 'paidTo', 'ABC Medical Suppliers', 'paidBy', 'Priya',
    'paidAt', to_char((now() at time zone 'Asia/Kolkata')::date, 'YYYY-MM-DD') || 'T15:45:00', 'bankOrApp', 'Google Pay',
    'missing', jsonb_build_array(), 'engine', 'tesseract.js',
    'ocr', jsonb_build_object('confidence', 92, 'status_explicit', true,
      'field_confidence', jsonb_build_object('amount', 95, 'paidAt', 90, 'status', 96, 'referenceId', 93))) || over
$$;
-- Upload as the current user (what the app does): row inserted as needs_user_review, then process_payment_proof is called.
create function test.upload(p_biz uuid, p_sha text, p_ed jsonb) returns uuid language plpgsql as $$
declare v uuid := gen_random_uuid();
begin
  insert into expense_intake(id, business_id, uploaded_by, document_type, storage_path, original_filename, mime_type, file_size, status, screenshot_sha256, extracted_data)
  values (v, p_biz, auth.uid(), 'upi', p_biz || '/intake/' || v || '.png', 'proof.png', 'image/png', 1000, 'needs_user_review', p_sha, p_ed);
  return v;
end $$;
grant execute on all functions in schema test to authenticated, anon;

insert into auth.users(id, email) values
 ('00000000-0000-0000-0000-0000000000a1', 'owner@x.in'), ('00000000-0000-0000-0000-0000000000a2', 'p1@x.in'),
 ('00000000-0000-0000-0000-0000000000a3', 'p2@x.in'),    ('00000000-0000-0000-0000-0000000000b1', 'other@x.in'),
 ('00000000-0000-0000-0000-0000000000c1', 'outsider@x.in');

set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false);
select create_business('Biz A') as biz \gset
select create_business('x') is not null;  -- owner A also creates a second throwaway business (must stay isolated)
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b1', false);
select create_business('Biz B') as biz_b \gset
reset role;
insert into business_members(business_id, user_id, role) values (:'biz', '00000000-0000-0000-0000-0000000000a2', 'partner'), (:'biz', '00000000-0000-0000-0000-0000000000a3', 'partner');
select id as m_owner from business_members where business_id = :'biz' and user_id = '00000000-0000-0000-0000-0000000000a1' \gset
select id as m_p1 from business_members where business_id = :'biz' and user_id = '00000000-0000-0000-0000-0000000000a2' \gset
select id as m_p2 from business_members where business_id = :'biz' and user_id = '00000000-0000-0000-0000-0000000000a3' \gset
select set_config('test.biz', :'biz', false);

------------------------------------------------------------------------------------------------ happy path
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', false);   -- partner 1 (NOT the owner) uploads
select test.upload(:'biz', 'sha-good-1', test.good()) as i1 \gset
select process_payment_proof(:'i1') as r1 \gset
select test.check((:'r1'::jsonb ->> 'outcome') = 'auto_recorded', '1. reliable proof from a non-owner member is recorded automatically');
select (:'r1'::jsonb ->> 'expense_id')::uuid as e1 \gset
reset role;

select test.check((select amount from expenses where id = :'e1') = 5000 and (select recorded_by from expenses where id = :'e1') = '00000000-0000-0000-0000-0000000000a2', '2. expense recorded: correct amount, uploader is recorded_by');
select test.check((select count(*) from transactions where business_id = :'biz' and status = 'success' and reference_id = '123456789012' and payee_name = 'ABC Medical Suppliers'
   and upi_id = 'abc@okaxis' and screenshot_sha256 = 'sha-good-1' and evidence_level = 'screenshot_unverified' and occurred_at = (to_char((now() at time zone 'Asia/Kolkata')::date, 'YYYY-MM-DD') || 'T15:45:00+05:30')::timestamptz) = 1,
   '3. transaction recorded once with reference, payee, UPI id, screenshot hash and IST time');
select test.check((select paid_by_member from payments where expense_id = :'e1') = :'m_p1'::uuid, '4. payer is the uploading member');
select test.check((select sum(amount) from expense_allocations where expense_id = :'e1') = 5000 and (select sum(percent) from expense_allocations where expense_id = :'e1') = 100
   and (select count(*) from expense_allocations where expense_id = :'e1') = 3, '5. 3-way equal split totals exactly 100% / the full amount');
select test.check((select status || '|' || resolution || '|' || reviewed_by::text || '|' || uploaded_by::text from expense_intake where id = :'i1')
   = 'approved|auto_recorded|00000000-0000-0000-0000-0000000000a2|00000000-0000-0000-0000-0000000000a2', '6. intake: approved, auto_recorded, uploader accountable, no owner involved');
select test.check((select array_agg(action order by id) from expense_intake_audit where intake_id = :'i1') = array['uploaded', 'ocr_saved', 'auto_recorded'], '7. audit: uploaded, ocr_saved (with confidence), auto_recorded');
select test.check((select (payload->'ocr'->>'confidence')::numeric from expense_intake_audit where intake_id = :'i1' and action = 'ocr_saved') = 92, '8. audit keeps the OCR confidence');
select test.check((select (payload->'decision'->'policy'->>'min_confidence')::numeric from expense_intake_audit where intake_id = :'i1' and action = 'auto_recorded') = 80, '9. audit keeps the policy that justified automatic recording');
select test.check((select recorded_expenses || '|' || successful_payments || '|' || outgoing_payments || '|' || pending_reviews from business_financial_summary where business_id = :'biz') = '5000.00|5000.00|5000.00|0', '10. dashboard totals update immediately and count the payment once');

set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', false);
select test.check((process_payment_proof(:'i1')::jsonb ->> 'already_processed') = 'true', '11. retrying process is idempotent');
reset role;
select test.check((select count(*) from expenses where business_id = :'biz') = 1 and (select count(*) from transactions where business_id = :'biz') = 1, '12. retry created no second expense or transaction');
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false);
select test.check((select recorded_expenses from business_financial_summary where business_id = :'biz') = 5000, '13. owner sees the same total, without having approved anything');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a3', false);
select test.check((select recorded_expenses from business_financial_summary where business_id = :'biz') = 5000 and test.n('select 1 from expenses') = 1, '14. other partner sees the same record');
reset role;

------------------------------------------------------------------------------------------------ uncertain OCR -> review queue, never counted
create table test.cases(label text, over jsonb, sha text, expect text, field text);
insert into test.cases values
 ('amount missing',          '{"amount":null,"amountCandidates":[]}', 'u1', 'amount_missing', null),
 ('amount ambiguous',        '{"amount":null,"amountCandidates":[500,700]}', 'u2', 'amount_ambiguous', null),
 ('amount out of range',     '{"amount":1000000000}', 'u3', 'amount_out_of_range', null),
 ('status pending',          '{"status":"pending"}', 'u4', 'status_pending', null),
 ('status failed',           '{"status":"failed"}', 'u5', 'status_failed', null),
 ('status missing',          '{"status":null}', 'u6', 'status_unclear', null),
 ('status only from "Paid"', '{"ocr":{"confidence":92,"status_explicit":false,"field_confidence":{"amount":95,"paidAt":90,"status":96,"referenceId":93}}}', 'u7', 'status_unclear', null),
 ('date missing',            '{"paidAt":null}', 'u8', 'date_missing', null),
 ('date in future',          '{"paidAt":"2999-01-01T10:00:00"}', 'u9', 'date_in_future', null),
 ('date too old',            '{"paidAt":"2020-01-01T10:00:00"}', 'u10', 'date_too_old', null),
 ('reference missing',       '{"referenceId":null}', 'u11', 'reference_missing', null),
 ('low confidence: amount',  '{"ocr":{"confidence":92,"status_explicit":true,"field_confidence":{"amount":60,"paidAt":90,"status":96,"referenceId":93}}}', 'u12', 'low_confidence', 'amount'),
 ('low confidence: reference','{"referenceId":"999900001111","ocr":{"confidence":92,"status_explicit":true,"field_confidence":{"amount":95,"paidAt":90,"status":96,"referenceId":70}}}', 'u13', 'low_confidence', 'referenceId'),
 ('low overall (no field conf)','{"ocr":{"confidence":55,"status_explicit":true}}', 'u14', 'low_confidence', 'amount'),
 ('no OCR metadata',         '{"ocr":null}', 'u15', 'confidence_unavailable', null),
 ('OCR failed',              '{"ocr":{"confidence":0,"failed":true}}', 'u16', 'ocr_failed', null),
 ('duplicate reference (recorded)', '{"referenceId":"123456789012"}', 'u17', 'duplicate_reference', null),
 ('duplicate reference (case/space)', '{"referenceId":"1234 5678 9012"}', 'u18', 'duplicate_reference', null),
 ('duplicate screenshot (recorded)', '{"referenceId":"555500006666"}', 'sha-good-1', 'duplicate_screenshot', null);
update test.cases set over = coalesce(over, '{}') where true;
grant select on test.cases to authenticated;
create table test.case_out(label text, outcome text, has_reason boolean, status text, counted boolean);
grant insert on test.case_out to authenticated;
-- unique references per case unless the case sets one
update test.cases set over = over || jsonb_build_object('referenceId', 'REF-' || md5(label)) where not (over ? 'referenceId');

set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', false);
do $$
declare c record; i uuid; r jsonb; before_n bigint; after_n bigint; biz uuid := current_setting('test.biz')::uuid;
begin
  for c in select * from test.cases order by sha loop
    select count(*) into before_n from expenses where business_id = biz;     -- visible to the member under RLS
    i := test.upload(biz, c.sha, test.good(c.over));
    r := process_payment_proof(i);
    select count(*) into after_n from expenses where business_id = biz;
    insert into test.case_out values (c.label, r->>'outcome',
       exists (select 1 from jsonb_array_elements(r->'reasons') x where x->>'code' = c.expect and (c.field is null or x->>'field' = c.field)),
       (select status from expense_intake where id = i), after_n <> before_n);
  end loop;
end $$;
reset role;
select test.check(outcome = 'needs_review' and has_reason and status = 'needs_user_review' and not counted, '15. uncertain -> review queue with the right reason, nothing recorded: ' || label) from test.case_out order by label;
select test.check((select count(*) from test.case_out) = 19, '16. all 19 uncertain scenarios were exercised');
select test.check((select recorded_expenses || '|' || successful_payments || '|' || outgoing_payments || '|' || pending_reviews from business_financial_summary where business_id = :'biz') = '5000.00|5000.00|5000.00|19',
   '17. uncertain uploads add only to Pending reviews; recorded/successful/outgoing totals unchanged');
select test.check((select count(*) from expense_intake where business_id = :'biz' and duplicate_of is not null) = 0, '18. recorded-duplicates have no duplicate_of (nothing earlier in review)');

-- an implausible payee read by OCR is dropped, never stored; the payment itself is still recorded
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', false);
select test.upload(:'biz', 'payee-1', test.good('{"referenceId":"PAYEE0000001","paidTo":"Name"}')) as ipy \gset
select test.check((process_payment_proof(:'ipy')::jsonb ->> 'outcome') = 'auto_recorded', '18a. proof with a garbage payee still records');
reset role;
select test.check((select payee_name is null from transactions where business_id = :'biz' and reference_id = 'PAYEE0000001'), '18b. the garbage payee ("Name") was not stored');
select test.check((select description from expenses e join transactions t on t.id = e.transaction_id where t.reference_id = 'PAYEE0000001') like 'Payment via%', '18c. description falls back to the payment app, not the bad name');

-- policy switches
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', false);
select test.throws(format($q$select set_intake_policy(%L, false, 80, true)$q$, :'biz'), '19. a non-owner cannot change the automatic recording policy', 'Only the business owner');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false);
select set_intake_policy(:'biz', true, 95, true);
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', false);
select test.upload(:'biz', 'p1', test.good('{"referenceId":"POL000000001"}')) as ip1 \gset
select test.check((process_payment_proof(:'ip1')::jsonb -> 'reasons' -> 0 ->> 'code') = 'low_confidence', '20. raising the confidence threshold to 95 sends 90-95% reads to review');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false);
select set_intake_policy(:'biz', false, 80, true);
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', false);
select test.upload(:'biz', 'p2', test.good('{"referenceId":"POL000000002"}')) as ip2 \gset
select test.check((process_payment_proof(:'ip2')::jsonb -> 'reasons' -> 0 ->> 'code') = 'auto_record_disabled', '21. automatic recording can be switched off for the business');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false);
select set_intake_policy(:'biz', true, 80, false);
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', false);
select test.upload(:'biz', 'p3', test.good('{"referenceId":null}')) as ip3 \gset
select test.check((process_payment_proof(:'ip3')::jsonb ->> 'outcome') = 'auto_recorded', '22. with "require reference" off, a proof without reference can be recorded (hash still protects duplicates)');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false);
select set_intake_policy(:'biz', true, 80, true);   -- restore defaults
reset role;
delete from business_intake_policy where business_id = :'biz';

------------------------------------------------------------------------------------------------ manual correction by the uploader (no owner)
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', false);
select id as i_fix from expense_intake where business_id = :'biz' and screenshot_sha256 = 'u1' \gset
select test.throws(format($q$select approve_expense_intake(%L, %L::jsonb)$q$, :'i_fix', jsonb_build_object('amount', 750, 'transaction_date', to_char(current_date, 'YYYY-MM-DD'), 'description', 'Fixed', 'status', 'pending', 'transaction_id', 'FIX000000001')::text),
   '23. a pending payment cannot be confirmed as an expense', 'only confirmed successful');
select approve_expense_intake(:'i_fix', jsonb_build_object('amount', 750, 'transaction_date', to_char(current_date, 'YYYY-MM-DD'), 'description', 'Stationery', 'status', 'success',
   'transaction_id', 'FIX000000001', 'receiver_name', 'Anand Stationery', 'source', 'paytm', 'notes', 'checked on bank app')) as e_fix \gset
reset role;
select test.check((select status || '|' || resolution || '|' || reviewed_by::text from expense_intake where id = :'i_fix') = 'approved|manually_confirmed|00000000-0000-0000-0000-0000000000a2', '24. uploader corrects and confirms with no owner approval; recorded as manually_confirmed');
select test.check((select corrected_fields from expense_intake where id = :'i_fix') @> array['amount', 'receiver_name'], '25. corrected fields are recorded (amount, receiver_name)');
select test.check((select count(*) from expense_intake_audit where intake_id = :'i_fix' and action = 'approved' and payload->'corrected_fields' @> '"amount"'::jsonb and actor = '00000000-0000-0000-0000-0000000000a2') = 1, '26. audit records who confirmed and what was corrected');
select test.check((select recorded_expenses || '|' || pending_reviews from business_financial_summary where business_id = :'biz') = '15750.00|20', '27. totals after correction: 5000 x 3 + 750 recorded; pending = 21 uploads waiting minus the one just corrected');
-- equal split with 3 members works (the earlier function failed for every team size)
select test.check((select sum(percent) from expense_allocations where expense_id = :'e_fix'::uuid) = 100, '28. manual confirm now works and splits exactly 100%');

-- duplicates cannot be forced through manual confirmation either
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', false);
select id as i_dup from expense_intake where business_id = :'biz' and screenshot_sha256 = 'sha-good-1' and id <> :'i1' \gset
select test.throws(format($q$select approve_expense_intake(%L, %L::jsonb)$q$, :'i_dup', jsonb_build_object('amount', 5000, 'transaction_date', to_char(current_date, 'YYYY-MM-DD'), 'description', 'again', 'status', 'success', 'transaction_id', 'NEWREF0000001')::text),
  '29. the same screenshot cannot be recorded twice, even by manual confirmation', 'transactions_shot_uniq');
select test.throws(format($q$select approve_expense_intake((select id from expense_intake where screenshot_sha256 = 'u17'), %L::jsonb)$q$, jsonb_build_object('amount', 5000, 'transaction_date', to_char(current_date, 'YYYY-MM-DD'), 'description', 'again', 'status', 'success', 'transaction_id', '123456789012')::text),
  '30. the same transaction ID cannot be recorded twice, even by manual confirmation', 'transactions_ref');
select test.throws(format($q$select approve_expense_intake((select id from expense_intake where screenshot_sha256 = 'u18'), %L::jsonb)$q$, jsonb_build_object('amount', 5000, 'transaction_date', to_char(current_date, 'YYYY-MM-DD'), 'description', 'again', 'status', 'success', 'transaction_id', ' 1234 5678 9012')::text),
  '31. a reference that differs only by case/spaces is also blocked', 'transactions_ref_norm_uniq');
reset role;
select test.check((select count(*) from expenses where business_id = :'biz') = 4, '32. blocked attempts left no partial records (4 expenses: 3 auto + 1 manual)');

-- a later duplicate upload while the first is still waiting is flagged against the earlier one
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', false);
select test.upload(:'biz', 'ord-1', test.good('{"referenceId":null,"amount":null,"amountCandidates":[]}')) as o1 \gset
select process_payment_proof(:'o1');                       -- earlier, needs review (amount missing)
select test.upload(:'biz', 'ord-1', test.good('{"referenceId":"ORD000000002"}')) as o2 \gset
select test.check((process_payment_proof(:'o2')::jsonb -> 'reasons' -> 0 ->> 'code') = 'duplicate_screenshot', '33. same file uploaded again while the first awaits review: later copy flagged');
reset role;
select test.check((select duplicate_of from expense_intake where id = :'o2') = :'o1'::uuid, '34. the later copy points at the earlier upload (duplicate_of)');

------------------------------------------------------------------------------------------------ permissions and isolation
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a3', false);       -- partner 2 is a member but not the uploader
select test.throws(format($q$select process_payment_proof(%L)$q$, :'o1'), '35. only the uploader can trigger automatic processing of an upload', 'upload not found');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b1', false);       -- owner of ANOTHER business
select test.throws(format($q$select process_payment_proof(%L)$q$, :'o1'), '36. another business cannot process this upload', 'upload not found');
select test.throws(format($q$select approve_expense_intake(%L, '{}'::jsonb)$q$, :'o1'), '37. another business cannot confirm it', 'not a member');
select test.throws(format($q$select reject_expense_intake(%L, 'x')$q$, :'o1'), '38. another business cannot reject it', 'not a member');
select test.check(test.n('select 1 from expense_intake') = 0 and test.n('select 1 from expense_intake_audit') = 0 and test.n('select 1 from expenses') = 0, '39. another business sees no uploads, audit rows or expenses');
select test.check((select recorded_expenses from business_financial_summary where business_id = :'biz') is null, '40. another business cannot read this business totals');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c1', false);       -- signed in, member of nothing
select test.throws(format($q$select process_payment_proof(%L)$q$, :'o1'), '41. a non-member cannot process uploads', 'upload not found');
select test.throws(format($q$select test.upload(%L, 's', '{}'::jsonb)$q$, :'biz'), '42. a non-member cannot upload into the business', 'row-level security');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', false);
select test.throws(format($q$insert into expense_intake(business_id, uploaded_by, document_type, storage_path, original_filename, mime_type, file_size, status) values (%L, auth.uid(), 'upi', 'p', 'p.png', 'image/png', 10, 'approved')$q$, :'biz'), '43. a client cannot insert an upload that is already approved', 'unreviewed');
select test.throws(format($q$update expense_intake set status = 'approved' where id = %L$q$, :'o1'), '44. a client cannot mark an upload approved directly', 'review actions');
select test.throws(format($q$update expense_intake set resolution = 'auto_recorded', reviewed_by = auth.uid() where id = %L$q$, :'o1'), '45. a client cannot forge resolution / reviewer', 'review actions');
select test.throws(format($q$insert into expense_intake_audit(intake_id, business_id, actor, action, payload) values (%L, %L, auth.uid(), 'approved', '{}')$q$, :'o1', :'biz'), '46. a client cannot write audit rows', 'permission denied');
select test.throws($q$select evaluate_payment_proof((select e from expense_intake e limit 1))$q$, '47. internal decision function is not callable by clients', 'permission denied');
select test.throws(format($q$update business_intake_policy set min_confidence = 50 where business_id = %L$q$, :'biz'), '48. clients cannot edit the policy table directly', 'permission denied');
reset role;
select test.check((select count(*) from expense_intake_audit where payload ? 'forged') = 0, '49. no forged audit rows exist');

------------------------------------------------------------------------------------------------ rollback: a failure while posting leaves nothing behind
create function test.boom() returns trigger language plpgsql as $$ begin raise exception 'simulated failure while posting'; end $$;
create trigger boom before insert on journal_lines for each row execute function test.boom();
select count(*) as exp_before from expenses where business_id = :'biz' \gset
select count(*) as tx_before from transactions where business_id = :'biz' \gset
select count(*) as pay_before from payments where business_id = :'biz' \gset
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', false);
select test.upload(:'biz', 'rb-1', test.good('{"referenceId":"RB0000000001"}')) as rb \gset
select process_payment_proof(:'rb') as rb_res \gset
reset role;
select test.check((:'rb_res'::jsonb ->> 'outcome') = 'needs_review' and (:'rb_res'::jsonb -> 'reasons' -> 0 ->> 'code') = 'posting_failed', '50. a failure while posting sends the proof to review (posting_failed)');
select test.check((select count(*) from expenses where business_id = :'biz') = :exp_before and (select count(*) from transactions where business_id = :'biz') = :tx_before
   and (select count(*) from payments where business_id = :'biz') = :pay_before, '51. rollback: no expense, transaction or payment was left behind');
select test.check((select status from expense_intake where id = :'rb') = 'needs_user_review', '52. the upload stays in the review queue');
drop trigger boom on journal_lines;
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', false);
select test.check((process_payment_proof(:'rb')::jsonb ->> 'outcome') = 'auto_recorded', '53. after the fault is fixed, retrying records it exactly once');
reset role;

------------------------------------------------------------------------------------------------ totals use ALL records (the old dashboard summed only the latest 20)
insert into expenses(business_id, description, amount, expense_date, recorded_by)
  select :'biz', 'bulk ' || g, 10, current_date, '00000000-0000-0000-0000-0000000000a2' from generate_series(1, 30) g;
insert into transactions(business_id, source, reference_id, amount, status, evidence_level) values
  (:'biz', 'manual', 'T-PEND-1', 300, 'pending', 'verified'), (:'biz', 'manual', 'T-FAIL-1', 400, 'failed', 'verified'), (:'biz', 'manual', 'T-OK-1', 200, 'success', 'verified');
select test.check((select recorded_expenses from business_financial_summary where business_id = :'biz') = (select sum(amount) from expenses where business_id = :'biz'), '54. Recorded expenses = sum of every expense (30 extra rows included)');
select test.check((select successful_payments from business_financial_summary where business_id = :'biz') = (select sum(amount) from transactions where business_id = :'biz' and status = 'success'), '55. Successful payments = every successful transaction; failed excluded');
select test.check((select outgoing_payments from business_financial_summary where business_id = :'biz') = (select sum(amount) from transactions where business_id = :'biz' and status in ('success', 'pending')), '56. Outgoing payments = successful + pending transactions');
select test.check((select outgoing_payments - successful_payments from business_financial_summary where business_id = :'biz') = 300, '57. pending adds to outgoing only');
select test.check((select pending_reviews from business_financial_summary where business_id = :'biz') = (select count(*) from expense_intake where business_id = :'biz' and status in ('pending_ai_review', 'needs_user_review')), '58. Pending reviews counts every intake awaiting correction');

\pset tuples_only off
\pset format aligned
select label, detail from test.results where not passed order by label;
select count(*) filter (where passed) as passed, count(*) filter (where not passed) as failed, count(*) as total from test.results;
do $$ begin if exists (select 1 from test.results where not passed) then raise exception 'DB TESTS FAILED'; end if; end $$;
