#!/usr/bin/env bash
set -euo pipefail

readonly app_path="/Applications/FS Explorer.app"
readonly process_pattern='^/Applications/FS Explorer[.]app/Contents/MacOS/desktop$'

is_running() {
  pgrep -f "$process_pattern" >/dev/null 2>&1
}

if is_running; then
  printf '正在退出 FS Explorer…\n'
  osascript -e 'tell application id "com.fsexplorer.desktop" to quit'

  # 保留应用内的未保存修改确认；超时后报错，不强制杀进程。
  for ((attempt = 0; attempt < 50; attempt++)); do
    if ! is_running; then
      break
    fi
    sleep 0.2
  done

  if is_running; then
    printf 'FS Explorer 尚未退出。请处理未保存修改的关闭确认后，再运行 make refresh。\n' >&2
    exit 1
  fi
fi

open "$app_path"
