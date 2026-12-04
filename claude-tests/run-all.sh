#!/bin/bash
# Run every suite in this directory against a test RT: set up the fixture
# (setup.pl), restart RT (RT_RESTART), then one summary line per suite.
# Environment: see helper.js (RT_URL, RTPATH, CHROME, RT_RESTART, ...).
cd "$(dirname "$0")" || exit 1
: "${RT_RESTART:?set RT_RESTART to a command that restarts RT}"
out=$(perl setup.pl 2>&1) || { echo "$out"; exit 1; }
echo "$out" | grep -v "^\[" | head -1
eval "$RT_RESTART" || exit 1
status=0
for t in basic lazy cascade fail multi dupecheck search search-asset search-stored search-names stock; do
  out=$(node "$t.js" 2>&1)
  pass=$(echo "$out" | grep -c '^PASS'); fail=$(echo "$out" | grep -c '^FAIL'); crash=$(echo "$out" | grep -c '^CRASH')
  printf '%-14s %3d passed, %d failed%s\n' "$t" "$pass" "$fail" "$( [ "$crash" -gt 0 ] && echo ', CRASHED')"
  echo "$out" | grep -E '^FAIL|^CRASH' | head -5
  [ "$fail" -gt 0 ] || [ "$crash" -gt 0 ] && status=1
done
exit $status
