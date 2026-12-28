#!/bin/bash
# AI Hunter · macOS 本地安装包启动器 (2026-12-16)
#
# 由 AI Hunter.app/Contents/MacOS/AI Hunter 调用:
#   1) 首次运行: 弹出设置向导 (称呼 / 手机号 / 密码) -> 释放空库模板 -> 写入管理员账号
#   2) 生成并保存本地配置 (AUTH_SECRET / LLM_KEY_ENCRYPTION_KEY 等, 权限 600)
#   3) 启动前自动备份数据库 (保留最近 7 份)
#   4) 选择可用端口, 只监听 127.0.0.1, 启动内置 Next standalone 服务
#   5) 健康检查通过后打开默认浏览器
#
# 自动化测试可用环境变量覆盖:
#   AI_HUNTER_DATA_DIR / AI_HUNTER_PORT
#   AIHUNTER_SETUP_NAME / AIHUNTER_SETUP_PHONE / AIHUNTER_SETUP_PASSWORD
#   AIHUNTER_NO_OPEN=1

set -u

BUNDLE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
RES="$BUNDLE_DIR/Resources"
APP_DIR="$RES/app"
NODE_BIN="$RES/node/bin/node"
TPL_DB="$RES/template.db"
SEED_SCRIPT="$RES/scripts/local-db-seed.mjs"

export PATH="/usr/bin:/bin:/usr/sbin:/sbin:$RES/node/bin:$PATH"

DATA_DIR="${AI_HUNTER_DATA_DIR:-$HOME/.ai-hunter}"
DATA_SUB="$DATA_DIR/data"
LOG_DIR="$DATA_DIR/logs"
BACKUP_DIR="$DATA_DIR/backups"
UPLOAD_DIR="$DATA_DIR/uploads"
DB_FILE="$DATA_SUB/ai-hunter.db"
ENV_FILE="$DATA_DIR/config.env"
PID_FILE="$DATA_DIR/server.pid"
PORT_FILE="$DATA_DIR/port"
DEFAULT_PORT="${AI_HUNTER_PORT:-3000}"
LOG_FILE="$LOG_DIR/launcher.log"

mkdir -p "$DATA_SUB" "$LOG_DIR" "$BACKUP_DIR" "$UPLOAD_DIR" 2>/dev/null
exec >>"$LOG_FILE" 2>&1

log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*"; }

dialog() {
  osascript -e "display dialog \"$1\" buttons {\"好的\"} default button \"好的\" with title \"AI Hunter\"" >/dev/null 2>&1 || true
}

ask_text() {
  # $1=提示文案  $2=1 时隐藏输入
  local prompt="$1" hidden="${2:-0}" out
  if [ "$hidden" = "1" ]; then
    out="$(osascript <<APPLESCRIPT
try
  set r to display dialog "${prompt}" default answer "" buttons {"取消", "下一步"} default button "下一步" with title "AI Hunter" with hidden answer
  return text returned of r
on error number -128
  return "__CANCEL__"
end try
APPLESCRIPT
)"
  else
    out="$(osascript <<APPLESCRIPT
try
  set r to display dialog "${prompt}" default answer "" buttons {"取消", "下一步"} default button "下一步" with title "AI Hunter"
  return text returned of r
on error number -128
  return "__CANCEL__"
end try
APPLESCRIPT
)"
  fi
  printf '%s' "$out"
}

FIRST_RUN=0
SETUP_NAME="${AIHUNTER_SETUP_NAME:-}"
SETUP_PHONE="${AIHUNTER_SETUP_PHONE:-}"
SETUP_PASSWORD="${AIHUNTER_SETUP_PASSWORD:-}"

if [ ! -s "$DB_FILE" ]; then
  FIRST_RUN=1

  if [ -z "$SETUP_PHONE" ] || [ -z "$SETUP_PASSWORD" ]; then
    osascript -e 'display dialog "欢迎使用 AI Hunter。第一次启动只需要设置您的登录账号，大约 10 秒。设置完成后会自动打开浏览器。" buttons {"开始设置"} default button "开始设置" with title "AI Hunter"' >/dev/null 2>&1 || true

    # 称呼
    while true; do
      SETUP_NAME="$(ask_text "您的称呼（显示在系统里，例如：张顾问）" 0)"
      if [ "$SETUP_NAME" = "__CANCEL__" ]; then
        dialog "已取消设置，下次启动会重新引导。"
        exit 0
      fi
      SETUP_NAME="$(printf '%s' "$SETUP_NAME" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
      if [ -n "$SETUP_NAME" ]; then break; fi
      dialog "称呼不能为空，请重新输入。"
    done

    # 手机号 (11 位大陆手机号, 与系统登录校验一致)
    while true; do
      SETUP_PHONE="$(ask_text "登录手机号（11 位大陆手机号）" 0)"
      if [ "$SETUP_PHONE" = "__CANCEL__" ]; then
        dialog "已取消设置，下次启动会重新引导。"
        exit 0
      fi
      SETUP_PHONE="$(printf '%s' "$SETUP_PHONE" | tr -d '[:space:]')"
      if [[ "$SETUP_PHONE" =~ ^1[3-9][0-9]{9}$ ]]; then break; fi
      dialog "手机号格式不对，请输入 11 位中国大陆手机号。"
    done

    # 密码 (隐藏输入 + 二次确认)
    while true; do
      SETUP_PASSWORD="$(ask_text "请设置登录密码（至少 6 位）" 1)"
      if [ "$SETUP_PASSWORD" = "__CANCEL__" ]; then
        dialog "已取消设置，下次启动会重新引导。"
        exit 0
      fi
      if [ "${#SETUP_PASSWORD}" -lt 6 ] || [ "${#SETUP_PASSWORD}" -gt 64 ]; then
        dialog "密码长度需要在 6 到 64 位之间。"
        continue
      fi
      local_confirm="$(ask_text "请再输入一次密码确认" 1)"
      if [ "$local_confirm" = "__CANCEL__" ]; then
        dialog "已取消设置，下次启动会重新引导。"
        exit 0
      fi
      if [ "$local_confirm" = "$SETUP_PASSWORD" ]; then break; fi
      dialog "两次输入的密码不一致，请重新设置。"
    done
  else
    # 自动化测试: 允许环境变量直接提供称呼 (缺省「我」)
    if [ -z "$SETUP_NAME" ]; then SETUP_NAME="我"; fi
  fi

  log "首次启动: 初始化本地数据库"
  rm -f "$DB_FILE" "$DB_FILE-wal" "$DB_FILE-shm"
  if ! cp "$TPL_DB" "$DB_FILE"; then
    log "复制模板数据库失败: $TPL_DB -> $DB_FILE"
    dialog "初始化失败：找不到模板数据库。请重新解压安装包后再试。"
    exit 1
  fi

  INIT_ADMIN_NAME="$SETUP_NAME" INIT_ADMIN_PHONE="$SETUP_PHONE" INIT_ADMIN_PASSWORD="$SETUP_PASSWORD" \
    "$NODE_BIN" "$SEED_SCRIPT" "$DB_FILE" >> "$LOG_FILE" 2>&1
  if [ $? -ne 0 ] || [ ! -s "$DB_FILE" ]; then
    log "初始化管理员账号失败"
    rm -f "$DB_FILE" "$DB_FILE-wal" "$DB_FILE-shm"
    dialog "初始化账号失败，请重试。如果反复失败，请把日志目录发给技术支持：$LOG_DIR"
    exit 1
  fi
  unset SETUP_PASSWORD
  log "首次启动初始化完成 (账号: $SETUP_PHONE)"
fi

# 生成本地配置 (首次运行)
if [ ! -f "$ENV_FILE" ]; then
  AUTH_SECRET="$("$NODE_BIN" -e 'process.stdout.write(require("crypto").randomBytes(32).toString("hex"))')"
  ENC_KEY="$("$NODE_BIN" -e 'process.stdout.write(require("crypto").randomBytes(32).toString("base64"))')"
  CRON_SECRET="$("$NODE_BIN" -e 'process.stdout.write(require("crypto").randomBytes(16).toString("hex"))')"
  umask 077
  cat > "$ENV_FILE" <<ENVEOF
DATABASE_URL=file:$DB_FILE
AUTH_SECRET=$AUTH_SECRET
LLM_KEY_ENCRYPTION_KEY=$ENC_KEY
CRON_SECRET=$CRON_SECRET
AI_HUNTER_UPLOAD_DIR=$UPLOAD_DIR
DEFAULT_WORKSPACE_ID=ws-default-001
ENVEOF
  chmod 600 "$ENV_FILE" 2>/dev/null || true
  log "已生成本地配置: $ENV_FILE"
fi

# 读取本地配置 (DATABASE_URL / AUTH_SECRET / LLM_KEY_ENCRYPTION_KEY 等)
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

# 单实例: 已在运行则直接打开浏览器
if [ -f "$PID_FILE" ]; then
  OLD_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then
    OLD_PORT="$(cat "$PORT_FILE" 2>/dev/null || echo "$DEFAULT_PORT")"
    log "服务已在运行 pid=$OLD_PID port=$OLD_PORT"
    if [ "${AIHUNTER_NO_OPEN:-0}" != "1" ]; then
      open "http://127.0.0.1:$OLD_PORT/login" >/dev/null 2>&1 || true
    fi
    exit 0
  fi
  rm -f "$PID_FILE"
fi

# 启动前自动备份 (首次初始化刚建的库不备份), 保留最近 7 份
if [ "$FIRST_RUN" = "0" ] && [ -s "$DB_FILE" ]; then
  STAMP="$(date '+%Y%m%d-%H%M%S')"
  if cp "$DB_FILE" "$BACKUP_DIR/ai-hunter-$STAMP.db" 2>/dev/null; then
    ls -1t "$BACKUP_DIR"/ai-hunter-*.db 2>/dev/null | awk 'NR>7' | while IFS= read -r old; do
      rm -f "$old" 2>/dev/null || true
    done
    log "已备份数据库: ai-hunter-$STAMP.db"
  fi
fi

port_free() {
  "$NODE_BIN" -e 'const net=require("net");const p=+process.argv[1];const s=net.createServer();s.once("error",()=>process.exit(1));s.listen(p,"127.0.0.1",()=>s.close(()=>process.exit(0)));' "$1" >/dev/null 2>&1
}

PORT="$DEFAULT_PORT"
TRIES=0
while [ "$TRIES" -lt 30 ]; do
  if port_free "$PORT"; then break; fi
  PORT=$((PORT + 1))
  TRIES=$((TRIES + 1))
done
if ! port_free "$PORT"; then
  log "没有可用端口 ($DEFAULT_PORT-$((DEFAULT_PORT + 29)))"
  dialog "端口 $DEFAULT_PORT 起连续 30 个端口都被占用，请关闭其他程序后重试。"
  exit 1
fi
echo "$PORT" > "$PORT_FILE"

cd "$APP_DIR" || { log "找不到应用目录: $APP_DIR"; exit 1; }

export NODE_ENV=production
export HOSTNAME=127.0.0.1
export PORT
export NEXT_TELEMETRY_DISABLED=1
export NEXT_PUBLIC_APP_URL="http://127.0.0.1:$PORT"

log "启动服务: port=$PORT app=$APP_DIR"
nohup "$NODE_BIN" server.js >> "$LOG_DIR/server.log" 2>&1 &
NEW_PID=$!
echo "$NEW_PID" > "$PID_FILE"

READY=0
TRIES=0
while [ "$TRIES" -lt 120 ]; do
  if ! kill -0 "$NEW_PID" 2>/dev/null; then break; fi
  if curl -fsS --max-time 2 "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 0.5
  TRIES=$((TRIES + 1))
done

if [ "$READY" != "1" ]; then
  log "服务启动失败 pid=$NEW_PID port=$PORT"
  kill "$NEW_PID" 2>/dev/null || true
  rm -f "$PID_FILE"
  if [ "$FIRST_RUN" = "1" ]; then
    # 首次初始化失败: 清掉半成品库, 下次启动重新引导
    rm -f "$DB_FILE" "$DB_FILE-wal" "$DB_FILE-shm"
  fi
  dialog "AI Hunter 启动失败。请把日志目录发给技术支持：$LOG_DIR"
  exit 1
fi

log "启动成功 pid=$NEW_PID port=$PORT"
if [ "${AIHUNTER_NO_OPEN:-0}" != "1" ]; then
  open "http://127.0.0.1:$PORT/login" >/dev/null 2>&1 || true
fi
exit 0
