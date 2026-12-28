#!/bin/bash
# AI Hunter · macOS 停止脚本 (由「停止 AI Hunter.app」调用)
set -u

DATA_DIR="${AI_HUNTER_DATA_DIR:-$HOME/.ai-hunter}"
PID_FILE="$DATA_DIR/server.pid"
PORT_FILE="$DATA_DIR/port"
LOG_DIR="$DATA_DIR/logs"

mkdir -p "$LOG_DIR" 2>/dev/null
exec >>"$LOG_DIR/launcher.log" 2>&1

log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*"; }

if [ -f "$PID_FILE" ]; then
  PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
    kill "$PID" 2>/dev/null || true
    TRIES=0
    while [ "$TRIES" -lt 30 ]; do
      kill -0 "$PID" 2>/dev/null || break
      sleep 0.3
      TRIES=$((TRIES + 1))
    done
    if kill -0 "$PID" 2>/dev/null; then
      kill -9 "$PID" 2>/dev/null || true
    fi
    log "已停止 AI Hunter (pid=$PID)"
  else
    log "未发现运行中的 AI Hunter (清理失效 pid 文件)"
  fi
  rm -f "$PID_FILE" "$PORT_FILE"
else
  log "未发现 pid 文件，AI Hunter 可能未在运行"
fi

if [ "${AIHUNTER_NO_DIALOG:-0}" != "1" ]; then
  osascript -e 'display notification "AI Hunter 已停止，下次双击 AI Hunter 图标即可重新启动。" with title "AI Hunter"' >/dev/null 2>&1 || true
fi
exit 0
