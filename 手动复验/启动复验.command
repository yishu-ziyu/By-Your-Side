#!/bin/zsh
set -eu
cd "$(dirname "$0")/.."
export PATH="$HOME/.local/bin:/opt/homebrew/bin:$PATH"
export GOMAXPROCS=1 TSX_DISABLE_CACHE=1
if /usr/bin/curl --noproxy '*' -fsS --max-time 2 http://127.0.0.1:41873/ 2>/dev/null | /usr/bin/grep -q 'By Your Side · 重试与任务归属'; then
  echo "复验环境已在运行，请访问 http://127.0.0.1:41873/"
  exit 0
fi
echo "启动后请在浏览器访问 http://127.0.0.1:41873/ 。关闭本窗口可以停止本次启动的环境。"
exec node --import tsx 手动复验/server.mts
