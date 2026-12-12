#!/usr/bin/env bash
# Post-deploy smoke check. Usage: scripts/smoke.sh https://your-service.onrender.com
set -u
BASE="${1:?usage: smoke.sh <base-url>}"; BASE="${BASE%/}"
fail=0
check() { # name path expected-status
  code=$(curl -s -o /dev/null -m 60 -w '%{http_code}' "$BASE$2")
  if [ "$code" = "$3" ]; then echo "PASS $1 ($code)"; else echo "FAIL $1 (got $code, want $3)"; fail=1; fi
}
start=$(date +%s)
check "home page" "/" 200
echo "first response took $(( $(date +%s) - start ))s (cold start)"
check "shared history is unavailable" "/api/weather/history" 404
check "unknown api is not a 5xx" "/api/nope" 404
# One real search, so a missing or refused weather key fails the check. It uses up to three weather calls.
code=$(curl -s -o /dev/null -m 60 -w '%{http_code}' -H 'Content-Type: application/json' -d '{"cityName":"Howell, MI"}' "$BASE/api/weather/")
if [ "$code" = 200 ]; then echo "PASS a city search ($code)"; else echo "FAIL a city search (got $code, want 200)"; fail=1; fi
exit $fail
