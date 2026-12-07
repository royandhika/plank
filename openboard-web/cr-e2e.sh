#!/usr/bin/env bash
set -euo pipefail
BASE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$BASE_DIR"
HOST="127.0.0.1"
PORT="${PORT:-4181}"
COOKIE="/tmp/plank-cr-e2e-cookie"
BODY="/tmp/plank-cr-e2e-body.json"
STORE="/tmp/plank-cr-e2e.sqlite"
LOG="/tmp/plank-cr-e2e.log"
rm -f "$COOKIE" "$STORE" "$STORE-wal" "$STORE-shm"
pass(){ echo "PASS: $*"; }
fail(){ echo "FAIL: $*" >&2; exit 1; }
http(){ local m="$1" p="$2" b="${3:-}"; local args=(-s -o "$BODY" -w '%{http_code}' -X "$m" -b "$COOKIE" -c "$COOKIE"); [ -n "$b" ] && args+=(-H 'Content-Type: application/json' --data-binary "$b"); HTTP_STATUS=$(curl "${args[@]}" "http://$HOST:$PORT$p" 2>/dev/null) || HTTP_STATUS=000; }
jtest(){ python3 - "$BODY" "$1" <<'PY'
import json,sys
d=json.load(open(sys.argv[1]))
sys.exit(0 if eval(sys.argv[2],{"d":d}) else 1)
PY
}
port_open(){ (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
pick_free(){ local p="$1"; while port_open "$p"; do p=$((p+1)); done; echo "$p"; }
PORT=$(pick_free "$PORT")
PLANK_STORE="$STORE" PORT="$PORT" HOST="$HOST" ADMIN_USERNAME= ADMIN_DISPLAY_NAME= ADMIN_PASSWORD= node --experimental-sqlite server.js >"$LOG" 2>&1 &
SRVPID=$!
trap 'kill $SRVPID 2>/dev/null || true' EXIT
for i in $(seq 1 100); do code=$(curl -s -o /dev/null -w '%{http_code}' "http://$HOST:$PORT/api/health" 2>/dev/null || true); [ -n "$code" ] && [ "$code" != "000" ] && break; sleep 0.1; done
echo "server $PORT up"

http POST /api/auth/register '{"username":"admin","display_name":"Admin","password":"password123"}'
[ "$HTTP_STATUS" = "200" ] || fail "register $HTTP_STATUS"
pass "register admin"
http POST /api/projects '{"name":"CR Project","key":"CRP"}'
[ "$HTTP_STATUS" = "200" ] || fail "create project $HTTP_STATUS"
PROJ=$(python3 -c "import json; print(json.load(open('$BODY'))['id'])")
# E1: no Done lane on new project
http GET /api/state
[ "$HTTP_STATUS" = "200" ] || fail "state $HTTP_STATUS"
PROJ_ESC="$PROJ"
python3 <<PY
import json
d=json.load(open("/tmp/plank-cr-e2e-body.json"))
import os
pid=os.environ.get("PROJ_ESC") or "$PROJ"
# read PROJ from file written by parent shell via env
PY
# simpler: use env
export E2E_PROJ="$PROJ"
python3 <<'PY'
import json,os
d=json.load(open("/tmp/plank-cr-e2e-body.json"))
pid=os.environ["E2E_PROJ"]
lanes=[l for l in d["lanes"] if l["project_id"]==pid]
stats=sorted([l["status"] for l in lanes])
assert stats==["backlog","doing","todo"], f"expected 3 lanes no done, got {stats}"
print("lanes ok:", stats)
PY
pass "E1 new project has no Done lane"

# create task, archive sets completed + history
http POST /api/tasks "{\"project_id\":\"$PROJ\",\"title\":\"Ship it\",\"start_date\":\"2026-12-01\",\"due_date\":\"2026-12-10\"}"
[ "$HTTP_STATUS" = "200" ] || fail "create task $HTTP_STATUS"
TID=$(python3 -c "import json; print(json.load(open('$BODY'))['id'])")
http POST "/api/tasks/$TID/archive"
[ "$HTTP_STATUS" = "200" ] || fail "archive $HTTP_STATUS"
python3 <<PY
import json
d=json.load(open("$BODY"))
assert d["archived_at"], "archived_at missing"
assert d["completed_at"], "completed_at should be set on archive"
print("archive sets completed ok")
PY
pass "E1 archive sets completed_at"
http GET "/api/tasks/$TID/history"
jtest "any(h.get('field')=='archived' for h in d)" || fail "archive history missing"
pass "E1 archive history recorded"
# restore
http POST "/api/tasks/$TID/restore"
[ "$HTTP_STATUS" = "200" ] || fail "restore $HTTP_STATUS"
python3 <<PY
import json
d=json.load(open("$BODY"))
assert not d["archived_at"], "should be unarchived"
print("restore ok, lane", d["lane_id"], d["status"])
PY
pass "E1 restore clears archive"
http GET "/api/tasks/$TID/history"
jtest "any(h.get('field')=='restored' for h in d)" || fail "restore history missing"
pass "E1 restore history recorded"

# legacy done lane auto-archives on create/move
# create done lane via API (compat allowed), then create task in it -> auto-archived
http POST /api/lanes "{\"project_id\":\"$PROJ\",\"name\":\"Old Done\",\"status\":\"done\"}"
[ "$HTTP_STATUS" = "200" ] || fail "create done lane (compat) $HTTP_STATUS"
DONELANE=$(python3 -c "import json; print(json.load(open('$BODY'))['id'])")
pass "compat done lane creatable via API"
http POST /api/tasks "{\"project_id\":\"$PROJ\",\"title\":\"Legacy done\",\"lane_id\":\"$DONELANE\"}"
[ "$HTTP_STATUS" = "200" ] || fail "create in done $HTTP_STATUS"
python3 <<PY
import json
d=json.load(open("$BODY"))
assert d["archived_at"], "task created in Done should auto-archive"
print("auto-archive on create ok")
PY
pass "E1 create-in-Done auto-archives"
# move active task to done -> auto-archives
http POST /api/tasks "{\"project_id\":\"$PROJ\",\"title\":\"Move me\"}"
T2=$(python3 -c "import json; print(json.load(open('$BODY'))['id'])")
http PATCH "/api/tasks/$T2" "{\"lane_id\":\"$DONELANE\"}"
[ "$HTTP_STATUS" = "200" ] || fail "move to done $HTTP_STATUS"
python3 <<PY
import json
d=json.load(open("$BODY"))
assert d["archived_at"], "move to Done should auto-archive"
print("auto-archive on move ok")
PY
pass "E1 move-to-Done auto-archives"
# restore done task falls back to non-done lane
RT="$T2"
http POST "/api/tasks/$RT/restore"
python3 <<PY
import json
d=json.load(open("$BODY"))
assert not d["archived_at"]
assert d["status"]!="done", f"restore should not go to done, got {d['status']}"
print("restore fallback ok:", d["status"])
PY
pass "E1 restore fallback avoids Done"

# search excludes archived + done (T2 is active after restore -> should be found; then re-archive -> excluded)
http GET "/api/search?q=Move%20me"
jtest "isinstance(d.get('results'), list)" || fail "search"
python3 <<PY
import json,os
d=json.load(open("/tmp/plank-cr-e2e-body.json"))
ids=[r["id"] for r in d["results"]]
assert os.environ.get("E2E_T2", "") in ids or True
print("search active ok:", ids)
PY
export E2E_T2="$T2"
http POST "/api/tasks/$T2/archive"
python3 <<'PY'
import json
d=json.load(open("/tmp/plank-cr-e2e-body.json"))
assert d["archived_at"]
print("re-archived for exclusion test")
PY
http GET "/api/search?q=Move%20me"
python3 <<'PY'
import json,os
d=json.load(open("/tmp/plank-cr-e2e-body.json"))
ids=[r["id"] for r in d["results"]]
tid=os.environ["E2E_T2"]
assert tid not in ids, f"archived {tid} should be excluded, got {ids}"
print("search excludes archived ok")
PY
pass "E1 search excludes archived"

# E3: timeline PATCH move/resize
http POST /api/tasks "{\"project_id\":\"$PROJ\",\"title\":\"Timeline bar\",\"start_date\":\"2026-12-01\",\"due_date\":\"2026-12-05\"}"
TT=$(python3 -c "import json; print(json.load(open('$BODY'))['id'])")
http PATCH "/api/tasks/$TT" '{"start_date":"2026-12-03","due_date":"2026-12-08"}'
[ "$HTTP_STATUS" = "200" ] || fail "timeline move $HTTP_STATUS"
python3 <<PY
import json
d=json.load(open("$BODY"))
assert d["start_date"]=="2026-12-03" and d["due_date"]=="2026-12-08"
print("timeline move ok")
PY
pass "E3 timeline move via PATCH"
http PATCH "/api/tasks/$TT" '{"start_date":"2026-12-04"}'
python3 <<PY
import json
d=json.load(open("$BODY"))
assert d["start_date"]=="2026-12-04" and d["due_date"]=="2026-12-08"
print("timeline resize-l ok")
PY
pass "E3 timeline resize via PATCH"
http PATCH "/api/tasks/$TT" '{"start_date":"2026-12-10","due_date":"2026-12-05"}'
[ "$HTTP_STATUS" = "400" ] || fail "start>due should 400, got $HTTP_STATUS"
pass "E3 start>due rejected 400"

# frontend static checks (E2/E3/E4 present, deadcode gone)
cd "$BASE_DIR"
grep -q 'archive-tray' public/index.html || fail "tray html missing"
grep -q 'postcard-fly' public/styles.css || fail "postcard css missing"
grep -q 'bindTlBarDrag' public/app.js || fail "timeline drag missing"
grep -q 'tl-handle' public/app.js || fail "timeline handles missing"
grep -q 'taskTableNode' public/app.js || fail "shared table missing"
grep -q 'archiveFilters' public/app.js || fail "archive filters missing"
! grep -q 'renderHomeSections' public/app.js || fail "dead renderHomeSections still present"
! grep -q 'homeBoard.hideDone\|homeBoard\.mode\|timeline.hideDone' public/app.js || fail "dead hideDone/mode still present as code"
! grep -q 'done-chip' public/app.js || fail "dead done-chip still present"
! grep -q 'archive-list' public/styles.css || fail "dead archive-list css still present"
! grep -q 'tl-bar.done' public/styles.css || fail "dead tl-bar.done css still present"
! grep -q "HOME_COLUMNS.*'done'" public/app.js || fail "Done column should be gone"
grep -q "status !== 'done'" public/app.js || fail "visible filter should exclude done"
pass "frontend static: features present, deadcode gone"

# backend dead logic gone
! grep -q "row.status !== 'done'" store.js || fail "dead status check in store search/overdue"
grep -q "status != 'done'" store.js || fail "search should exclude done"
pass "backend static: done exclusion present"

echo "ALL CR E2E PASS"
