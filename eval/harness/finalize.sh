#!/bin/bash
set -eo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
RUN=$(cd "${1:?usage: finalize.sh <runDir>}" && pwd)
if [ -z "${BYS_TASKS:-}" ] && grep -Eq '"BYS-D[0-9]+"' "$RUN/run.json"; then
  export BYS_TASKS="$HERE/../tasks/duplex.jsonl"
elif [ -n "${BYS_TASKS:-}" ] && [[ "$BYS_TASKS" != /* ]]; then
  export BYS_TASKS="$PWD/$BYS_TASKS"
fi
cd "$RUN"
find . -mindepth 2 -maxdepth 2 -name 'BYS-*.json' | grep -E '^\./[^_/][^/]*/BYS-D?[0-9]+\.json$' | grep -v '^\./judge/' | sed 's|^\./||' | sort > _to_judge.txt || true
echo "candidates: $(wc -l < _to_judge.txt) (fresh verdicts are skipped)"
node "$HERE/judge-list.mjs" "$RUN" "$RUN/_to_judge.txt" "${JUDGE_CONC:-4}" | tail -1 || { echo "判分没有跑完，没有生成报告。修好上面的错误后再运行一次，判过的不会重判。" >&2; exit 1; }
python3 "$HERE/analyze.py" "$RUN" > /dev/null && python3 "$HERE/charts.py" "$RUN"
