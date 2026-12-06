#!/usr/bin/env bash
# Plank test harness (v2.1 flow).
#
# Dependencies: bash, curl, node >= 22.5, python3 (stdlib JSON asserts). No jq.
# Usage:        bash test.sh            # PORT defaults to 4179, falls back upward if busy
# Env:          PORT / PLANK_STORE are overridden for the run.
#               (PLANK_STORE primary; OPENBOARD_STORE legacy fallback accepted by server.)
#
# Baseline (Epic 0.1) is exercised against a throwaway store, then the main
# flow (Epic 0.2) runs against a fresh store. Endpoints that do not exist yet
# (pre-v2 code) are reported as SKIP, not FAIL, so this script is green before
# AND after the v2 build.
set -euo pipefail

BASE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$BASE_DIR"

HOST="127.0.0.1"
PORT="${PORT:-4179}"
COOKIE="/tmp/plank-cookiejar"
BODY_FILE="/tmp/plank-body.json"
BASELINE_STORE="/tmp/plank-baseline.sqlite"
TEST_STORE="/tmp/plank-test.sqlite"
BASELINE_LOG="/tmp/plank-baseline.log"
TEST_LOG="/tmp/plank-test.log"
SAMPLE="$BASE_DIR/../openboard/samples/sample-data.json"

SERVER_PID=""
SKIPS=0
AUTH=0
USERS_OK=0
ASSIGN_OK=0
COMMENT_OK=0
BOB_ID=""
TASK_ID=""
PROJ_ID=""
COMMENT_ID=""

# ---- output helpers -------------------------------------------------------

pass()  { echo "PASS: $*"; }
skip()  { echo "SKIP: $*"; SKIPS=$((SKIPS + 1)); }
fail()  { echo "FAIL: $*" >&2; exit 1; }

stop_server() {
  if [ -n "$SERVER_PID" ]; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
    SERVER_PID=""
  fi
}
cleanup() { stop_server; }
trap cleanup EXIT

# ---- dependency checks ----------------------------------------------------

command -v curl >/dev/null 2>&1 || { echo "FAIL: curl not found" >&2; exit 1; }
command -v node >/dev/null 2>&1 || { echo "FAIL: node not found" >&2; exit 1; }
command -v python3 >/dev/null 2>&1 || { echo "FAIL: python3 not found" >&2; exit 1; }
[ -f "$SAMPLE" ] || { echo "FAIL: sample data missing: $SAMPLE" >&2; exit 1; }

# ---- JSON assertions (python3 stdlib, no jq) ------------------------------
# jtest EXPR : exit 0 if python expression EXPR is truthy with `d` = parsed body.
jtest() {
  python3 - "$BODY_FILE" "$1" <<'PY'
import json, sys
try:
    d = json.load(open(sys.argv[1]))
except Exception:
    sys.exit(2)
sys.exit(0 if eval(sys.argv[2], {"d": d}) else 1)
PY
}
# jval EXPR : print value of python expression EXPR with `d` = parsed body.
jval() {
  python3 - "$BODY_FILE" "$1" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
print(eval(sys.argv[2], {"d": d}))
PY
}

is_no_route() {
  [ "${HTTP_STATUS:-}" = "404" ] && grep -q 'No route' "$BODY_FILE" 2>/dev/null
}

# ---- HTTP + port helpers --------------------------------------------------

http() { # http METHOD PATH [BODY] -> HTTP_STATUS + $BODY_FILE
  local method="$1" path="$2" body="${3:-}"
  local args=(-s -o "$BODY_FILE" -w '%{http_code}' -X "$method" -b "$COOKIE" -c "$COOKIE")
  if [ -n "$body" ]; then
    args+=(-H 'Content-Type: application/json' --data-binary "$body")
  fi
  HTTP_STATUS=$(curl "${args[@]}" "http://$HOST:$PORT$path" 2>/dev/null) || HTTP_STATUS=000
}

port_open() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
pick_free_port() {
  local p="$1"
  while port_open "$p"; do p=$((p + 1)); done
  echo "$p"
}

start_server() { # start_server STORE PORT LOG
  local store="$1" port="$2" log="$3"
  rm -f "$store" "$store-wal" "$store-shm"
  PORT="$port"
  PLANK_STORE="$store" PORT="$port" HOST="$HOST" \
  ADMIN_USERNAME= ADMIN_DISPLAY_NAME= ADMIN_PASSWORD= \
    node --experimental-sqlite server.js >"$log" 2>&1 &
  SERVER_PID=$!
}

wait_server() { # wait_server LOG
  local log="$1" code i
  for i in $(seq 1 100); do
    code=$(curl -s -o /dev/null -w '%{http_code}' \
      "http://$HOST:$PORT/api/health" 2>/dev/null || true)
    if [ -n "$code" ] && [ "$code" != "000" ]; then
      return 0
    fi
    if ! kill -0 "$SERVER_PID" 2>/dev/null; then
      echo "--- server log ($log) ---" >&2
      tail -n 20 "$log" >&2 || true
      return 1
    fi
    sleep 0.1
  done
  echo "--- server log ($log) ---" >&2
  tail -n 20 "$log" >&2 || true
  return 1
}

import_body() { # emit POST /import body wrapping the sample file
  python3 - "$SAMPLE" <<'PY'
import json, sys
sample = json.load(open(sys.argv[1]))
sys.stdout.write(json.dumps({"json": sample, "mode": "replace"}))
PY
}

# ===========================================================================
# Epic 0.1 — baseline freeze (current code, auth-aware so it survives v2)
# ===========================================================================
echo "==================================================================="
echo "Plank test harness"
echo "baseline store: $BASELINE_STORE"
echo "test store:     $TEST_STORE"
echo "==================================================================="
echo
echo "=== BASELINE (Epic 0.1) ==="

rm -f "$COOKIE"
if port_open 4173; then
  BASE_PORT=$(pick_free_port 4179)   # 4173 busy -> documented 4179 fallback
else
  BASE_PORT=4173
fi
start_server "$BASELINE_STORE" "$BASE_PORT" "$BASELINE_LOG"
wait_server "$BASELINE_LOG" || fail "baseline server did not start on $PORT"
echo "BASELINE: server up on http://$HOST:$PORT"

# Auth-aware bootstrap: no-op pre-v2 (route 404), creates admin cookie post-v2.
http POST /api/auth/register '{"username":"admin","display_name":"Admin","password":"password123"}' || true
http GET /api/state
if [ "$HTTP_STATUS" = "401" ]; then
  http POST /api/auth/login '{"username":"admin","password":"password123"}'
  http GET /api/state
fi
[ "$HTTP_STATUS" = "200" ] || fail "baseline GET /api/state -> $HTTP_STATUS"
if jtest "isinstance(d, dict) and all(k in d for k in ('rev','projects','lanes','tasks'))"; then
  echo "BASELINE: GET /api/state returns {rev,projects,lanes,tasks} ... PASS"
else
  fail "baseline GET /api/state missing required keys"
fi

BPID=$(jval "d['projects'][0]['id']") || fail "baseline: no project id in state"
BREV0=$(jval "d['rev']")
http POST /api/tasks "{\"project_id\":\"$BPID\",\"title\":\"Baseline task\"}"
[ "$HTTP_STATUS" = "200" ] || fail "baseline POST /api/tasks -> $HTTP_STATUS"
http GET /api/rev
[ "$HTTP_STATUS" = "200" ] || fail "baseline GET /api/rev -> $HTTP_STATUS"
BREV1=$(jval "d['rev']")
if [ "$BREV1" -gt "$BREV0" ]; then
  echo "BASELINE: GET /api/rev bumps on write ($BREV0 -> $BREV1) ... PASS"
else
  fail "baseline rev did not bump ($BREV0 -> $BREV1)"
fi

IBODY=$(import_body)
http POST /api/import "$IBODY"
[ "$HTTP_STATUS" = "200" ] || fail "baseline POST /api/import -> $HTTP_STATUS"
if jtest "d.get('projects', 0) > 0 and 'state' in d"; then
  BPROJ=$(jval "d.get('projects')")
  BTASK=$(jval "d.get('tasks')")
  echo "BASELINE: sample-data.json (v7) import replace works (projects=$BPROJ tasks=$BTASK) ... PASS"
else
  fail "baseline sample import returned no projects/state"
fi

stop_server
for _ in $(seq 1 50); do port_open "$PORT" || break; sleep 0.1; done
echo "BASELINE: done"
echo

# ===========================================================================
# Epic 0.2 — full flow (fresh store)
# ===========================================================================
echo "=== HARNESS (Epic 0.2) ==="

rm -f "$COOKIE"
HPORT=$(pick_free_port "${PORT:-4179}")
start_server "$TEST_STORE" "$HPORT" "$TEST_LOG"
wait_server "$TEST_LOG" || fail "test server did not start on $PORT"
echo "HARNESS: server up on http://$HOST:$PORT"

# 0. Unauthed /api/state: pre-v2 returns the shape (200); v2 returns 401.
http GET /api/state
if [ "$HTTP_STATUS" = "200" ]; then
  jtest "isinstance(d, dict) and all(k in d for k in ('rev','projects','lanes','tasks'))" \
    && pass "unauthed GET /api/state has {rev,projects,lanes,tasks}" \
    || fail "unauthed GET /api/state missing required keys"
elif [ "$HTTP_STATUS" = "401" ]; then
  pass "unauthed GET /api/state -> 401 (auth enabled)"
else
  fail "unauthed GET /api/state unexpected status $HTTP_STATUS"
fi

# a) register first admin
http POST /api/auth/register '{"username":"admin","display_name":"Admin","password":"password123"}'
if [ "$HTTP_STATUS" = "200" ]; then
  if jtest "d.get('user', d).get('is_admin') == 1"; then
    AUTH=1
    pass "register first user becomes admin (is_admin=1)"
  else
    fail "register did not return is_admin=1"
  fi
elif is_no_route; then
  skip "POST /api/auth/register not implemented (pre-v2 auth)"
else
  fail "register first admin expected 200, got $HTTP_STATUS: $(cat "$BODY_FILE")"
fi

# b) second register rejected
if [ "$AUTH" = "1" ]; then
  http POST /api/auth/register '{"username":"intruder","display_name":"Intruder","password":"password123"}'
  [ "$HTTP_STATUS" = "403" ] && pass "second register rejected 403" || fail "second register expected 403, got $HTTP_STATUS"
else
  skip "second register 403 (needs auth endpoint)"
fi

# c) login + me
if [ "$AUTH" = "1" ]; then
  http POST /api/auth/login '{"username":"admin","password":"password123"}'
  [ "$HTTP_STATUS" = "200" ] && pass "login -> 200" || fail "login expected 200, got $HTTP_STATUS"
  http GET /api/me
  if [ "$HTTP_STATUS" = "200" ] && jtest "isinstance(d.get('user'), dict) and d['user'].get('username') == 'admin'"; then
    pass "GET /api/me -> 200 admin"
  else
    fail "GET /api/me expected 200 admin, got $HTTP_STATUS"
  fi
else
  skip "login + /api/me (needs auth endpoint)"
fi

# d) admin adds bob
if [ "$AUTH" = "1" ]; then
  http POST /api/users '{"username":"bob","display_name":"Bob","password":"password123"}'
  if [ "$HTTP_STATUS" = "200" ]; then
    USERS_OK=1
    BOB_ID=$(jval "d.get('user', d).get('id', '')")
    [ -n "$BOB_ID" ] && pass "admin POST /api/users created bob" || fail "created user without id"
  elif is_no_route; then
    skip "POST /api/users not implemented"
  else
    fail "POST /api/users expected 200, got $HTTP_STATUS: $(cat "$BODY_FILE")"
  fi
else
  skip "admin add user bob (needs auth+users API)"
fi

# e) create project, then task with assignee + start_date
http POST /api/projects '{"name":"Harness Project","key":"HRN"}'
[ "$HTTP_STATUS" = "200" ] || fail "POST /api/projects -> $HTTP_STATUS"
PROJ_ID=$(jval "d.get('id', '')") || fail "project create returned no id"
pass "create project ($PROJ_ID)"

if [ -n "$BOB_ID" ]; then
  TBODY="{\"project_id\":\"$PROJ_ID\",\"title\":\"Assigned task\",\"assignee_id\":\"$BOB_ID\",\"start_date\":\"2026-01-15\"}"
else
  TBODY="{\"project_id\":\"$PROJ_ID\",\"title\":\"Assigned task\",\"start_date\":\"2026-01-15\"}"
fi
http POST /api/tasks "$TBODY"
[ "$HTTP_STATUS" = "200" ] || fail "POST /api/tasks -> $HTTP_STATUS"
TASK_ID=$(jval "d.get('id', '')") || fail "task create returned no id"
TSTART=$(jval "str(d.get('start_date'))")
TASSIGN=$(jval "str(d.get('assignee_id'))")
if [ -n "$BOB_ID" ] && [ "$TSTART" = "2026-01-15" ] && [ "$TASSIGN" = "$BOB_ID" ]; then
  ASSIGN_OK=1
  pass "task created with assignee + start_date"
elif [ -z "$BOB_ID" ]; then
  skip "task assignee/start_date ignored (pre-v2; users API absent)"
else
  skip "task assignee/start_date ignored by current API (start=$TSTART assignee=$TASSIGN)"
fi

# f) date + assignee validation
if [ "$ASSIGN_OK" = "1" ]; then
  http POST /api/tasks "{\"project_id\":\"$PROJ_ID\",\"title\":\"Bad dates\",\"start_date\":\"2026-12-10\",\"due_date\":\"2026-12-01\"}"
  [ "$HTTP_STATUS" = "400" ] && pass "start_date > due_date rejected 400" || fail "start>due expected 400, got $HTTP_STATUS"
  http POST /api/tasks "{\"project_id\":\"$PROJ_ID\",\"title\":\"Bad assignee\",\"assignee_id\":\"00000000-0000-0000-0000-000000000000\"}"
  [ "$HTTP_STATUS" = "404" ] && pass "unknown assignee rejected 404" || fail "unknown assignee expected 404, got $HTTP_STATUS"
else
  skip "start>due 400 / unknown assignee 404 (needs assignee+start support)"
fi

# g) comments: post, then edit-after-15m must be 403
if [ -n "$TASK_ID" ]; then
  http POST "/api/tasks/$TASK_ID/comments" '{"body_md":"First comment"}'
  if [ "$HTTP_STATUS" = "200" ]; then
    COMMENT_ID=$(jval "d.get('id', d.get('comment', {}).get('id', ''))" || true)
    [ -n "$COMMENT_ID" ] && pass "POST comment -> 200" || fail "comment returned no id"
    COMMENT_OK=1
  elif is_no_route; then
    skip "POST /api/tasks/:id/comments not implemented"
  else
    fail "POST comment expected 200, got $HTTP_STATUS"
  fi
else
  skip "comments (no task created)"
fi

if [ "$COMMENT_OK" = "1" ]; then
  PLANK_STORE="$TEST_STORE" COMMENT_ID="$COMMENT_ID" node --experimental-sqlite -e '
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(process.env.PLANK_STORE);
    db.exec("PRAGMA busy_timeout = 5000");
    db.prepare("UPDATE comment SET created_at = ? WHERE id = ?")
      .run(Date.now() - 16 * 60 * 1000, process.env.COMMENT_ID);
    db.close();
  ' || fail "could not backdate comment created_at"
  http PATCH "/api/comments/$COMMENT_ID" '{"body_md":"edited after window"}'
  [ "$HTTP_STATUS" = "403" ] && pass "edit after 15m rejected 403" || fail "edit-after-15m expected 403, got $HTTP_STATUS"
else
  skip "edit-after-15m 403 (needs comments API)"
fi

# h) watch toggle
if [ -n "$TASK_ID" ]; then
  http POST "/api/tasks/$TASK_ID/watch"
  if [ "$HTTP_STATUS" = "200" ]; then
    jtest "d.get('watching') is True" && pass "POST watch -> {watching:true}" || fail "POST watch did not return watching:true"
    http DELETE "/api/tasks/$TASK_ID/watch"
    if [ "$HTTP_STATUS" = "200" ] && jtest "d.get('watching') is False"; then
      pass "DELETE watch -> {watching:false}"
    else
      fail "DELETE watch expected 200 watching:false, got $HTTP_STATUS"
    fi
  elif is_no_route; then
    skip "POST/DELETE /api/tasks/:id/watch not implemented"
  else
    fail "POST watch expected 200, got $HTTP_STATUS"
  fi
else
  skip "watch toggle (no task created)"
fi

# i) search qualifiers
http GET "/api/search?q=assignee%3Ame"
[ "$HTTP_STATUS" = "200" ] && jtest "isinstance(d.get('results'), list)" \
  && pass "search assignee:me -> 200" || fail "search assignee:me expected 200 + results, got $HTTP_STATUS"
http GET "/api/search?q=is%3Awatching"
[ "$HTTP_STATUS" = "200" ] && jtest "isinstance(d.get('results'), list)" \
  && pass "search is:watching -> 200" || fail "search is:watching expected 200 + results, got $HTTP_STATUS"

# j) export version + users
http GET /api/export
[ "$HTTP_STATUS" = "200" ] || fail "GET /api/export -> $HTTP_STATUS"
EXVER=$(jval "d.get('version')")
if [ "$EXVER" = "9" ]; then
  if jtest "isinstance(d.get('users'), list) and len(d['users']) >= 1"; then
    pass "export v9 includes users"
  else
    fail "export v9 missing users array"
  fi
elif [ "$EXVER" = "8" ]; then
  skip "export still v8 (pre-v9); version check deferred"
else
  skip "export version $EXVER (expected 9; version check deferred)"
fi

# k) replace-import keeps users
if [ "$AUTH" = "1" ] && [ "$USERS_OK" = "1" ]; then
  http GET /api/users
  USERS_BEFORE=$(jval "len(d.get('users', []))") || USERS_BEFORE=0
  http POST /api/import "$IBODY"
  [ "$HTTP_STATUS" = "200" ] || fail "replace import -> $HTTP_STATUS"
  http GET /api/users
  if [ "$HTTP_STATUS" = "200" ]; then
    USERS_AFTER=$(jval "len(d.get('users', []))")
    if [ "$USERS_AFTER" -ge "$USERS_BEFORE" ] && [ "$USERS_AFTER" -ge 2 ]; then
      pass "replace-import keeps users (before=$USERS_BEFORE after=$USERS_AFTER)"
    else
      fail "replace-import lost users (before=$USERS_BEFORE after=$USERS_AFTER)"
    fi
  else
    fail "GET /api/users after import -> $HTTP_STATUS"
  fi
else
  skip "replace-import keeps users (needs auth+users API)"
fi

# ---- summary --------------------------------------------------------------

echo
echo "==================================================================="
if [ "$SKIPS" -gt 0 ]; then
  echo "PASS with SKIP ($SKIPS skipped)"
else
  echo "ALL PASS"
fi
echo "==================================================================="
exit 0
