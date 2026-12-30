#!/usr/bin/env bash
# Post-deploy smoke check. Usage: bash scripts/smoke.sh https://your-service.onrender.com
set -u
BASE="${1:?usage: bash scripts/smoke.sh <base-url>}"; BASE="${BASE%/}"
fail=0
pass() { echo "PASS $1 ($code)"; }
bad() { echo "FAIL $1 (got $code, $2)"; fail=1; }
get() { # path [curl options]: sets code and body. A cut or failed transfer is never a 200.
  local path=$1 reply; shift
  reply=$(curl -sS -m 60 -w '\n%{http_code}' "$@" "$BASE$path"); local transfer=$?
  code=${reply##*$'\n'}; body=${reply%$'\n'*}
  if [ "$transfer" != 0 ]; then code="$code, transfer error $transfer"; fi
}
check() { # name path expected-status
  get "$2"
  if [ "$code" = "$3" ]; then pass "$1"; else bad "$1" "want $3"; fi
}
start=$(date +%s)
get "/"
if [ "$code" = 200 ] && [[ "$body" == *'id="search-form"'* ]]; then pass "home page"; else bad "home page" "want 200 with the search box"; fi
echo "first response took $(( $(date +%s) - start ))s (cold start)"
check "shared history is unavailable" "/api/weather/history" 404
check "unknown api is not a 5xx" "/api/nope" 404
# A missing or refused weather key, or a provider that is down, must fail the check. The site keeps
# answers for five minutes, so each run asks for another spot (inland, between Kansas City and Chicago,
# where every spot has a place name). It uses two weather calls and does not test the search by name.
spot=$(printf '{"lat":%d.%04d,"lon":-%d.%04d}' $((38 + RANDOM % 3)) $((RANDOM % 10000)) $((89 + RANDOM % 6)) $((RANDOM % 10000)))
get "/api/weather/" -H 'Content-Type: application/json' -d "$spot"
days=$(grep -oE '"tempF":-?[0-9]' <<<"$body" | wc -l | tr -d ' ')
if [ "$code" = 200 ] && { [ "$days" = 6 ] || [ "$days" = 5 ]; }; then pass "a new weather search"; else bad "a new weather search" "$days days; want 200 with today and four or five more"; fi
exit $fail
