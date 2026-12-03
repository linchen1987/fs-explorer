#!/usr/bin/env bash
set -euo pipefail

# 仅支持从外部 Terminal 执行；应用内嵌终端会随旧应用一起退出。
readonly app_path="/Applications/FS Explorer.app"
readonly process_pattern='^/Applications/FS Explorer[.]app/Contents/MacOS/desktop$'
old_pids="$(pgrep -f "$process_pattern" || true)"
readonly old_pids

if [[ -z "$old_pids" ]]; then
  open "$app_path"
  exit
fi

printf '正在结束旧版 FS Explorer…\n'
while IFS= read -r old_pid; do
  if [[ -n "$old_pid" ]]; then
    kill -TERM "$old_pid"
  fi
done <<< "$old_pids"

# 外部 Terminal 不属于应用进程树，可以等待旧进程退出后再启动新实例。
while IFS= read -r old_pid; do
  if [[ -z "$old_pid" ]]; then
    continue
  fi
  for ((attempt = 0; attempt < 100; attempt++)); do
    if ! kill -0 "$old_pid" 2>/dev/null; then
      break
    fi
    sleep 0.1
  done
  if kill -0 "$old_pid" 2>/dev/null; then
    printf '旧进程（PID %s）未能退出，请手动结束后再运行 make refresh。\n' "$old_pid" >&2
    exit 1
  fi
done <<< "$old_pids"

open "$app_path"
