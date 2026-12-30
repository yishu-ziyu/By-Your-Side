#!/bin/zsh
set -eu
cd "$(dirname "$0")/.."
for pid in $(/usr/sbin/lsof -nP -t -iTCP:41827 -sTCP:LISTEN 2>/dev/null); do
  actual=$(/usr/sbin/lsof -a -p "$pid" -d cwd -Fn | /usr/bin/sed -n 's/^n//p')
  commandline=$(/bin/ps -p "$pid" -o command=)
  if [[ "$actual" = "$PWD" && "$commandline" = *'手动复验/server.mts'* ]]; then
    kill -TERM "$pid"
    echo '已停止本机复验页。'
  fi
done
