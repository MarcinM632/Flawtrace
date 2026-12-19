#!/usr/bin/env bash
# Live check of the agents the default benchmark does not measure: each one in the phase slot it may take, on the same
# seeded defects (eval/), scored and written to eval/history.jsonl with its efficiency per phase. It spends real tokens,
# about $6-8 for all of it on Claude Code; run `npm run eval` alone for the default flow (about $12).
#   bash scripts/verify-agents.sh            all of the runs below, one after another
#   bash scripts/verify-agents.sh pentest    only the runs whose line holds this word
# Extra options go to every run, e.g. EVAL_OPTS="--provider anthropic" (API key in ANTHROPIC_API_KEY).
set -u
cd "$(dirname "$0")/.."
# whitebox=svc / whitebox=mcp are not here: App B and App C are App A's copy (test/agent-validators.test.js), so their
# runs only repeated App A. For repeatability use `npm run eval -- --repeat N`.
RUNS=(
  "--phases static --agents static=planning"
  "--phases static --agents static=analysis"
  "--only BENCH-1 --phases design,api --agents api=qamcp --completion"
  "--only BENCH-1 --phases design,api --agents api=pentest"
  "--only BENCH-2 --phases design --agents design=implementation"
)
failed=0
for r in "${RUNS[@]}"; do
  if [ $# -gt 0 ] && [[ "$r" != *"$1"* ]]; then continue; fi
  echo "=== npm run eval -- $r ${EVAL_OPTS:-}"
  # shellcheck disable=SC2086
  node scripts/eval.js $r ${EVAL_OPTS:-} || { echo "--- this run failed; the next one still runs"; failed=$((failed + 1)); }
done
echo "Done. $failed run(s) failed. The results are in eval/history.jsonl and eval/results/."
exit $failed
