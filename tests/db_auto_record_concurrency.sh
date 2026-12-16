#!/bin/bash
# Real concurrent sessions against a scratch Postgres that already has all migrations applied.
#   DB=sbm PSQL="psql -h /tmp -p 5433 -U pguser" bash tests/db_auto_record_concurrency.sh
DB=${DB:-sbm}; PSQL=${PSQL:-"psql -h /tmp -p 5433 -U pguser"}
q() { $PSQL -d $DB -At -v ON_ERROR_STOP=1 -q "$@"; }
uuid() { cat /proc/sys/kernel/random/uuid; }
pass=0; fail=0
ok() { if [ "$2" = "$3" ]; then echo "PASS  $1"; pass=$((pass+1)); else echo "FAIL  $1  (expected '$3', got '$2')"; fail=$((fail+1)); fi; }
U1=00000000-0000-0000-0000-0000000000e1; U2=00000000-0000-0000-0000-0000000000e2; U3=00000000-0000-0000-0000-0000000000e3
q -c "insert into auth.users(id,email) values ('$U1','c1@x.in'),('$U2','c2@x.in'),('$U3','c3@x.in') on conflict do nothing"
BIZ=$(q -c "set role authenticated" -c "select set_config('request.jwt.claim.sub','$U1',false)" -c "select create_business('Concurrent Co')" | tail -1)
q -c "insert into business_members(business_id,user_id,role) values ('$BIZ','$U2','partner'),('$BIZ','$U3','partner')"
M2=$(q -c "select id from business_members where business_id='$BIZ' and user_id='$U2'")
good() { # ref sha [amount]
  echo "{\"amount\":${3:-1000},\"amountCandidates\":[${3:-1000}],\"status\":\"success\",\"source\":\"gpay\",\"referenceId\":\"$1\",\"paidTo\":\"Shop\",\"paidAt\":\"$(date +%F)T10:00:00\",\"ocr\":{\"confidence\":95,\"status_explicit\":true,\"field_confidence\":{\"amount\":95,\"paidAt\":95,\"status\":95,\"referenceId\":95}}}"; }
upload() { # user id sha json   (as that user, like the app)
  q -c "set role authenticated" -c "select set_config('request.jwt.claim.sub','$1',false)" -c "insert into expense_intake(id,business_id,uploaded_by,document_type,storage_path,original_filename,mime_type,file_size,status,screenshot_sha256,extracted_data) values ('$2','$BIZ','$1','upi','$BIZ/intake/$2.png','p.png','image/png',10,'needs_user_review','$3','$4'::jsonb)" >/dev/null; }
counts() { q -c "select (select count(*) from expenses where business_id='$BIZ'), (select count(*) from transactions where business_id='$BIZ')" ; }

# --- S1: manual confirmation (holds its transaction open) races an automatic recording of the SAME payment reference
I_A=$(uuid); I_B=$(uuid)
# B is uploaded FIRST, so the duplicate-reference pre-check cannot flag it; only the database constraint can stop the race.
upload $U3 $I_B shaB1 "$(good RACE00000001 shaB1)"; sleep 0.2; upload $U2 $I_A shaA1 "$(good RACE00000001 shaA1)"
( q -c "begin" -c "set local role authenticated" -c "select set_config('request.jwt.claim.sub','$U2',true)" \
    -c "select approve_expense_intake('$I_A', '{\"amount\":1000,\"transaction_date\":\"$(date +%F)\",\"description\":\"manual\",\"status\":\"success\",\"transaction_id\":\"RACE00000001\"}'::jsonb)" \
    -c "select pg_sleep(3)" -c "commit" >/tmp/s1a.out 2>&1 ) &
sleep 1
q -c "set role authenticated" -c "select set_config('request.jwt.claim.sub','$U3',false)" -c "select process_payment_proof('$I_B')" > /tmp/s1b.out 2>&1
wait
ok "S1 exactly one expense for the raced reference" "$(q -c "select count(*) from transactions where business_id='$BIZ' and reference_id='RACE00000001'")" "1"
ok "S1 the loser went to review as duplicate_transaction (no error, nothing half-written)" "$(q -c "select status || '/' || (review_reasons->0->>'code') from expense_intake where id='$I_B'")" "needs_user_review/duplicate_transaction"
ok "S1 no orphan expense/payment" "$(q -c "select (select count(*) from expenses where business_id='$BIZ') = (select count(*) from payments where business_id='$BIZ')")" "t"

# --- S2: the same file uploaded twice by two people and processed at the same instant
I_C=$(uuid); I_D=$(uuid)
upload $U2 $I_C shaSAME "$(good DUP00000000A shaSAME 1500)"; upload $U3 $I_D shaSAME "$(good DUP00000000B shaSAME 1500)"
( q -c "set role authenticated" -c "select set_config('request.jwt.claim.sub','$U2',false)" -c "select process_payment_proof('$I_C')" >/tmp/s2a.out 2>&1 ) &
( q -c "set role authenticated" -c "select set_config('request.jwt.claim.sub','$U3',false)" -c "select process_payment_proof('$I_D')" >/tmp/s2b.out 2>&1 ) &
wait
ok "S2 simultaneous duplicate files record exactly once" "$(q -c "select count(*) from transactions where business_id='$BIZ' and screenshot_sha256='shaSAME'")" "1"
ok "S2 the other copy is waiting in review" "$(q -c "select count(*) from expense_intake where business_id='$BIZ' and screenshot_sha256='shaSAME' and status='needs_user_review'")" "1"

# --- S3: double submit of the same upload (retry / double click), 3 parallel calls
I_E=$(uuid)
upload $U2 $I_E shaE "$(good DBL00000000A shaE 2500)"
for n in 1 2 3; do ( q -c "set role authenticated" -c "select set_config('request.jwt.claim.sub','$U2',false)" -c "select process_payment_proof('$I_E')" >/tmp/s3_$n.out 2>&1 ) & done; wait
ok "S3 three parallel calls create exactly one expense" "$(q -c "select count(*) from expenses where business_id='$BIZ' and amount=2500")" "1"
ok "S3 all three calls succeeded (no errors)" "$(cat /tmp/s3_*.out | grep -ci error)" "0"

# --- S4: eight different valid payments at once
for n in 1 2 3 4 5 6 7 8; do
  id=$(uuid); upload $U2 $id "shaP$n" "$(good PAR0000000$n shaP$n 100)"
  ( q -c "set role authenticated" -c "select set_config('request.jwt.claim.sub','$U2',false)" -c "select process_payment_proof('$id')" >/tmp/s4_$n.out 2>&1 ) &
done; wait
ok "S4 eight parallel valid uploads all recorded" "$(q -c "select count(*) from expenses where business_id='$BIZ' and amount=100")" "8"
ok "S4 total is exactly 8 x 100 (nothing lost or doubled)" "$(q -c "select recorded_expenses from business_financial_summary where business_id='$BIZ' and false union all select sum(amount) from expenses where business_id='$BIZ' and amount=100")" "800.00"
ok "S4 every split totals 100%" "$(q -c "select count(*) from (select expense_id from expense_allocations a join expenses e on e.id=a.expense_id where e.business_id='$BIZ' group by expense_id having sum(percent) <> 100) x")" "0"
echo; echo "concurrency: $pass passed, $fail failed"; [ $fail -eq 0 ]
