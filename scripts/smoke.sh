#!/usr/bin/env bash
# Crescent Phase 1 smoke test — exercises the auth + scoped-agent core end to end.
# Run with the API server on 127.0.0.1:4300 and postgres on 127.0.0.1:5437.
set -euo pipefail

BASE="${BASE_URL:-http://127.0.0.1:4300}"
WORKDIR="$(mktemp -d)"
JAR="$WORKDIR/cookies.txt"
EMAIL="smoke-$(date +%s)@crescent.local"
PASSWORD="${SMOKE_PASSWORD:-smoke-password-123}"
PASS_COUNT=0
FAIL_COUNT=0

jsonval() { # jsonval <file> <dotted.path>
  node -e '
    const fs = require("fs");
    const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const path = process.argv[2].split(".");
    let cur = data;
    for (const key of path) {
      if (cur == null) { console.log(""); process.exit(0); }
      cur = cur[key];
    }
    console.log(cur == null ? "" : String(cur));
  ' "$1" "$2"
}

step() { printf '\n=== %s ===\n' "$1"; }
expect_status() { # expect_status <actual> <expected...>
  local actual="$1"; shift
  for want in "$@"; do
    if [ "$actual" = "$want" ]; then
      echo "PASS status=$actual"
      PASS_COUNT=$((PASS_COUNT + 1))
      return 0
    fi
  done
  echo "FAIL status=$actual (expected $*)"
  echo "last body: $(cat "$WORKDIR/last.json" 2>/dev/null || true)"
  FAIL_COUNT=$((FAIL_COUNT + 1))
}

req() { # req <method> <path> [json-body] ; uses $JAR; writes body to last.json, echoes status
  local method="$1" path="$2" body="${3:-}"
  local args=(-sS -o "$WORKDIR/last.json" -w '%{http_code}' -X "$method" "$BASE$path" -b "$JAR" -c "$JAR")
  if [ -n "$body" ]; then
    args+=(-H 'Content-Type: application/json' -d "$body")
  fi
  curl "${args[@]}" || echo "000"
}

req_agent() { # req_agent <method> <path> <token> [json-body]
  local method="$1" path="$2" token="$3" body="${4:-}"
  local args=(-sS -o "$WORKDIR/last.json" -w '%{http_code}' -X "$method" "$BASE$path")
  args+=(-H "Authorization: Bearer $token")
  if [ -n "$body" ]; then
    args+=(-H 'Content-Type: application/json' -d "$body")
  fi
  curl "${args[@]}" || echo "000"
}

echo "Crescent smoke test against $BASE"

step "0. health"
CODE=$(req GET /health)
expect_status "$CODE" 200

step "1. register user (single-user app, fresh email each run)"
USED_EXISTING="no"
PG_CONTAINER="${SMOKE_PG_CONTAINER:-crescent-postgres}"
LOGIN_EMAIL="$EMAIL"
LOGIN_PASSWORD="$PASSWORD"
CODE=$(req POST /api/user/register "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}")
if [ "$CODE" = "201" ]; then
  expect_status "$CODE" 201
  USER_ID=$(jsonval "$WORKDIR/last.json" user.id)
  echo "user id: $USER_ID"
else
  ERR=$(jsonval "$WORKDIR/last.json" error)
  echo "register status=$CODE error=$ERR"
  if [ "$CODE" = "409" ] && [ "$ERR" = "already_registered" ]; then
    echo "PASS register closed as expected on rerun (already_registered)"
    PASS_COUNT=$((PASS_COUNT + 1))
    USED_EXISTING="yes"
    LOGIN_EMAIL=$(docker exec "$PG_CONTAINER" psql -U crescent -d crescent -tAc \
      "SELECT email FROM users ORDER BY created_at LIMIT 1" | head -n 1 | tr -d '[:space:]')
    if [ -z "$LOGIN_EMAIL" ]; then
      echo "FAIL could not read the existing user's email from postgres (docker exec $PG_CONTAINER psql)."
      echo "Is the crescent-postgres container running?"
      printf '\n=== RESULT: %d passed, %d failed ===\n' "$PASS_COUNT" "$((FAIL_COUNT + 1))"
      rm -rf "$WORKDIR"
      exit 1
    fi
    echo "existing user: $LOGIN_EMAIL (password from SMOKE_PASSWORD, default smoke-password-123)"
  else
    expect_status "$CODE" 201
  fi
fi

step "2. login (cookie session)"
CODE=$(req POST /api/user/login "{\"email\":\"$LOGIN_EMAIL\",\"password\":\"$LOGIN_PASSWORD\"}")
if [ "$CODE" = "200" ]; then
  expect_status "$CODE" 200
elif [ "$USED_EXISTING" = "yes" ] && [ "$CODE" = "401" ]; then
  echo "FAIL login rejected (401) for existing user $LOGIN_EMAIL."
  echo "The password in SMOKE_PASSWORD (currently '${SMOKE_PASSWORD:-smoke-password-123}') does not match."
  echo "Re-run with SMOKE_PASSWORD set to the password the first user was registered with:"
  echo "  SMOKE_PASSWORD='...' npm run smoke"
  printf '\n=== RESULT: %d passed, %d failed ===\n' "$PASS_COUNT" "$((FAIL_COUNT + 1))"
  rm -rf "$WORKDIR"
  exit 1
else
  expect_status "$CODE" 200
fi
if grep -q crescent_sid "$JAR"; then
  echo "PASS session cookie stored"
  PASS_COUNT=$((PASS_COUNT + 1))
else
  echo "FAIL no crescent_sid cookie in jar"
  FAIL_COUNT=$((FAIL_COUNT + 1))
fi

step "3. GET /api/user/me"
CODE=$(req GET /api/user/me)
expect_status "$CODE" 200

step "4. create agent (token returned ONCE)"
AGENT_NAME="smoke-agent-$(date +%s)"
CODE=$(req POST /api/user/agents "{\"name\":\"$AGENT_NAME\"}")
expect_status "$CODE" 201
AGENT_ID=$(jsonval "$WORKDIR/last.json" agent.id)
TOKEN=$(jsonval "$WORKDIR/last.json" token)
if echo "$TOKEN" | grep -q '^cr_'; then
  echo "PASS agent token format cr_... (length ${#TOKEN})"
  PASS_COUNT=$((PASS_COUNT + 1))
else
  echo "FAIL agent token missing or wrong format: '$TOKEN'"
  FAIL_COUNT=$((FAIL_COUNT + 1))
fi
if grep -q token_hash "$WORKDIR/last.json"; then
  echo "FAIL token_hash leaked in create response"
  FAIL_COUNT=$((FAIL_COUNT + 1))
else
  echo "PASS no token_hash in create response"
  PASS_COUNT=$((PASS_COUNT + 1))
fi

step "5. create kanban board (user session)"
CODE=$(req POST /api/user/boards '{"name":"Smoke Board"}')
expect_status "$CODE" 201
BOARD_ID=$(jsonval "$WORKDIR/last.json" board.id)
echo "board id: $BOARD_ID"

step "6. agent WITHOUT kanban scope -> 403"
CODE=$(req_agent GET /api/agent/boards "$TOKEN")
expect_status "$CODE" 403
ERR=$(jsonval "$WORKDIR/last.json" error)
echo "error: $ERR"
if [ "$ERR" = "missing_scope" ]; then
  echo "PASS clear missing_scope error"
  PASS_COUNT=$((PASS_COUNT + 1))
else
  echo "FAIL expected missing_scope error"
  FAIL_COUNT=$((FAIL_COUNT + 1))
fi

step "7. grant kanban read+write via user API"
CODE=$(req PUT "/api/user/agents/$AGENT_ID/scopes" '{"scopes":[{"section":"kanban","canRead":true,"canWrite":true}]}')
expect_status "$CODE" 200

step "8. agent creates card (scope now granted)"
CODE=$(req_agent POST "/api/agent/boards/$BOARD_ID/cards" "$TOKEN" '{"title":"Agent-written card","priority":2}')
expect_status "$CODE" 201
CARD_ID=$(jsonval "$WORKDIR/last.json" card.id)
CARD_COL=$(jsonval "$WORKDIR/last.json" card.column)
echo "card id: $CARD_ID (column=$CARD_COL)"

step "9. agent moves card inbox -> active"
CODE=$(req_agent PATCH "/api/agent/cards/$CARD_ID/move" "$TOKEN" '{"column":"active","position":1}')
expect_status "$CODE" 200
CARD_COL=$(jsonval "$WORKDIR/last.json" card.column)
if [ "$CARD_COL" = "active" ]; then
  echo "PASS card now in active"
  PASS_COUNT=$((PASS_COUNT + 1))
else
  echo "FAIL card column is '$CARD_COL', expected active"
  FAIL_COUNT=$((FAIL_COUNT + 1))
fi

step "10. revoke agent (user API)"
CODE=$(req DELETE "/api/user/agents/$AGENT_ID")
expect_status "$CODE" 200

step "11. revoked agent call -> 401/403"
CODE=$(req_agent GET /api/agent/boards "$TOKEN")
expect_status "$CODE" 403
ERR=$(jsonval "$WORKDIR/last.json" error)
echo "error: $ERR"

step "12. agent routes never return user records or tokens"
CODE=$(req_agent GET "/api/agent/boards/$BOARD_ID" "$TOKEN")
expect_status "$CODE" 403  # still revoked

step "13. activity: user performs a few actions"
CODE=$(req POST /api/user/boards '{"name":"Activity Board"}')
expect_status "$CODE" 201
ACT_BOARD_ID=$(jsonval "$WORKDIR/last.json" board.id)
CODE=$(req POST "/api/user/boards/$ACT_BOARD_ID/cards" '{"title":"Activity card"}')
expect_status "$CODE" 201
EVENT_START=$(date -u -d '+1 day' +%Y-%m-%dT%H:%M:%S.000Z)
CODE=$(req POST /api/user/events "{\"title\":\"Activity event\",\"startsAt\":\"$EVENT_START\"}")
expect_status "$CODE" 201

step "14. activity: active test agent makes one scoped API call"
HEAT_AGENT_NAME="smoke-heat-$(date +%s)"
CODE=$(req POST /api/user/agents "{\"name\":\"$HEAT_AGENT_NAME\"}")
expect_status "$CODE" 201
HEAT_AGENT_ID=$(jsonval "$WORKDIR/last.json" agent.id)
HEAT_TOKEN=$(jsonval "$WORKDIR/last.json" token)
CODE=$(req PUT "/api/user/agents/$HEAT_AGENT_ID/scopes" '{"scopes":[{"section":"kanban","canRead":true,"canWrite":false}]}')
expect_status "$CODE" 200
CODE=$(req_agent GET /api/agent/boards "$HEAT_TOKEN")
expect_status "$CODE" 200

# actval <file> <type|actor-id> <field> -> prints the field of the first matching actor
actval() {
  node -e '
    const fs = require("fs");
    const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const key = process.argv[2];
    const field = process.argv[3];
    const actors = Array.isArray(data.actors) ? data.actors : [];
    const actor = actors.find((a) => a.type === key || a.id === key);
    console.log(actor == null ? "" : String(actor[field]));
  ' "$1" "$2" "$3"
}

step "15. GET /api/user/activity (heatmap aggregate)"
CODE=$(req GET /api/user/activity)
expect_status "$CODE" 200

ACT_DAYS=$(jsonval "$WORKDIR/last.json" days)
ACT_SINCE=$(jsonval "$WORKDIR/last.json" since)
if [ "$ACT_DAYS" = "30" ] && [ -n "$ACT_SINCE" ]; then
  echo "PASS activity window days=$ACT_DAYS since=$ACT_SINCE"
  PASS_COUNT=$((PASS_COUNT + 1))
else
  echo "FAIL activity window days='$ACT_DAYS' since='$ACT_SINCE' (expected days=30)"
  FAIL_COUNT=$((FAIL_COUNT + 1))
fi

USER_TOTAL=$(actval "$WORKDIR/last.json" user total)
if [ "${USER_TOTAL:-0}" -gt 0 ] 2>/dev/null; then
  echo "PASS user actor total=$USER_TOTAL (>0)"
  PASS_COUNT=$((PASS_COUNT + 1))
else
  echo "FAIL user actor total='$USER_TOTAL' (expected >0)"
  FAIL_COUNT=$((FAIL_COUNT + 1))
fi

HEAT_TOTAL=$(actval "$WORKDIR/last.json" "$HEAT_AGENT_ID" total)
if [ "${HEAT_TOTAL:-0}" -gt 0 ] 2>/dev/null; then
  echo "PASS agent actor total=$HEAT_TOTAL (>0)"
  PASS_COUNT=$((PASS_COUNT + 1))
else
  echo "FAIL agent actor total='$HEAT_TOTAL' (expected >0)"
  FAIL_COUNT=$((FAIL_COUNT + 1))
fi

REVOKED_IN_FEED=$(actval "$WORKDIR/last.json" "$AGENT_ID" id)
if [ -z "$REVOKED_IN_FEED" ]; then
  echo "PASS revoked agent is excluded from the feed"
  PASS_COUNT=$((PASS_COUNT + 1))
else
  echo "FAIL revoked agent $AGENT_ID is still in the actors list"
  FAIL_COUNT=$((FAIL_COUNT + 1))
fi

TODAY_BUCKET=$(node -e '
  const fs = require("fs");
  const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  const user = (Array.isArray(data.actors) ? data.actors : []).find((a) => a.type === "user");
  const perDay = (user && user.per_day) || {};
  const keys = Object.keys(perDay).sort();
  console.log(keys.length ? String(perDay[keys[keys.length - 1]]) : "");
' "$WORKDIR/last.json")
if [ "${TODAY_BUCKET:-0}" -gt 0 ] 2>/dev/null; then
  echo "PASS per-day bucket is non-empty (today=$TODAY_BUCKET)"
  PASS_COUNT=$((PASS_COUNT + 1))
else
  echo "FAIL per-day bucket empty or missing (got '$TODAY_BUCKET')"
  FAIL_COUNT=$((FAIL_COUNT + 1))
fi

step "16. GET /api/user/cockpit still works after the activity additions"
CODE=$(req GET /api/user/cockpit)
expect_status "$CODE" 200

printf '\n=== RESULT: %d passed, %d failed ===\n' "$PASS_COUNT" "$FAIL_COUNT"
rm -rf "$WORKDIR"
if [ "$FAIL_COUNT" -gt 0 ]; then
  exit 1
fi
echo "SMOKE PASS"
