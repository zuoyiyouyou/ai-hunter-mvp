#!/bin/sh
# AI Hunter · 容器启动入口
# 解决问题:
#   #10 prisma standalone 拍平没有 prisma CLI → 走 node:22 内置 sqlite 写 init-db.mjs
#   #11 db 文件 root:root 644 nextjs 不能写 → chown + chmod 修复
#   v0.7.1: idempotent init (db 存在也跑, IF NOT EXISTS 自动跳过已存在的, 缺表自动补)
#   v0.7.2: lark-cli 自检 + 自动重装 (Dockerfile 装失败时 entrypoint 兜底)
#
# 行为:
#   1) 准备 /app/data 和 /app/uploads(目录存在 + 权限正确)
#   2) lark-cli 自检 (v0.7.2+) — 缺失时从 gh-proxy / GitHub 兜底重装
#   3) 跑 init-db.mjs (CREATE TABLE IF NOT EXISTS 自动幂等, seed 用 INSERT OR IGNORE 保护现有数据)
#   4) 启动 next.js (node server.js)

set -e

# 1) 数据目录准备(volume mount 进来的目录 chown 可能失败,容忍)
mkdir -p /app/data /app/uploads
chown nextjs:nodejs /app/data 2>/dev/null || true
chown nextjs:nodejs /app/uploads 2>/dev/null || true
chmod 775 /app/data /app/uploads 2>/dev/null || true

DB_FILE="/app/data/ai-hunter.db"

# 2) lark-cli 自检 (v0.7.2+) — Dockerfile 装失败时, 启动时兜底重装
# 修 v0.7.1 出现的 broken symlink 问题: /usr/local/bin/lark-cli -> @larksuite/cli/scripts/run.js (target 缺失)
# 走 gh-proxy 优先, GitHub 直连 fallback, 跟 Dockerfile 一致
# **用 set +e 局部容错**: 装失败不阻塞 next.js 启动 (D1 #9 飞书日历不可用, 其他功能 OK)
if ! command -v lark-cli >/dev/null 2>&1; then
  echo "[entrypoint] lark-cli not found, 启动时兜底安装..."
  LARK_INSTALLED=0
  set +e
  for URL in \
    "https://gh-proxy.com/https://github.com/larksuite/cli/releases/download/v1.0.69/lark-cli-1.0.69-linux-amd64.tar.gz" \
    "https://github.com/larksuite/cli/releases/download/v1.0.69/lark-cli-1.0.69-linux-amd64.tar.gz"; do
    echo "[entrypoint]   try: $URL"
    curl -fsSL --connect-timeout 15 --max-time 180 "$URL" -o /tmp/lark-cli.tar.gz 2>/dev/null
    SIZE=$(stat -c %s /tmp/lark-cli.tar.gz 2>/dev/null || echo 0)
    if [ "$SIZE" -ge 11000000 ]; then
      tar xzf /tmp/lark-cli.tar.gz -C /usr/local/bin/ lark-cli 2>/dev/null
      chmod +x /usr/local/bin/lark-cli
      rm -f /tmp/lark-cli.tar.gz
      echo "[entrypoint]   ✅ lark-cli installed (${SIZE} bytes)"
      LARK_INSTALLED=1
      break
    fi
  done
  set -e
  if [ "$LARK_INSTALLED" -eq 1 ]; then
    echo "[entrypoint]   lark-cli version: $(lark-cli --version 2>&1 | head -1)"
  else
    echo "[entrypoint]   ⚠️ lark-cli 兜底安装也失败, D1 #9 飞书日历事件不可用, 其他功能 OK"
  fi
else
  echo "[entrypoint] lark-cli $(lark-cli --version 2>&1 | head -1) OK"
fi

# 2.5) lark-cli config 兜底 (v0.7.3+): 容器内 /root/.lark-cli/config.json 不在 volume mount, 重启会丢
# bot identity 只用 App Secret (不需要 user auth login), 启动时从 .env.production 读 + config init
# 用 set +e 局部容错, 失败不阻塞 next.js 启动
if command -v lark-cli >/dev/null 2>&1; then
  LARK_CONFIG=/root/.lark-cli/config.json
  if [ ! -f "$LARK_CONFIG" ] || ! grep -q "cli_0000000000000001" "$LARK_CONFIG" 2>/dev/null; then
    echo "[entrypoint] lark-cli config 缺失, 启动时兜底 config init..."
    set +e
    if [ -n "$FEISHU_AI_HUNTER_APP_SECRET" ] && [ -n "$FEISHU_AI_HUNTER_APP_ID" ]; then
      echo "$FEISHU_AI_HUNTER_APP_SECRET" | lark-cli config init \
        --app-id "$FEISHU_AI_HUNTER_APP_ID" \
        --app-secret-stdin \
        --brand "feishu" 2>&1 | head -3
      LARK_CONFIG_OK=$?
      if [ "$LARK_CONFIG_OK" -eq 0 ]; then
        echo "[entrypoint]   ✅ lark-cli config 写入 (bot identity, app=${FEISHU_AI_HUNTER_APP_ID})"
      else
        echo "[entrypoint]   ⚠️ lark-cli config init 失败, D1 #9 飞书日历事件不可用, 其他功能 OK"
      fi
    else
      echo "[entrypoint]   ⚠️ FEISHU_AI_HUNTER_APP_ID / APP_SECRET 未注入, 跳过 lark-cli config init"
    fi
    set -e
  else
    echo "[entrypoint] lark-cli config OK (already configured for cli_0000000000000001)"
  fi
fi

# 3) Idempotent init (v0.7.1+): 永远跑 init-db.mjs, 缺表自动补, 已存在不动
# 解决 v0.6.1 → v0.7.0 升级时缺 4 张 LLM 新表的问题 (P2021 table not found 500)
if [ ! -s "$DB_FILE" ]; then
  echo "[entrypoint] DB 不存在,跑 init-db.mjs 初始化 (含 seed)..."
  INIT_MODE="create"
else
  DB_SIZE=$(stat -c '%s' "$DB_FILE" 2>/dev/null || echo "?")
  echo "[entrypoint] DB 已存在 (${DB_SIZE} bytes), 跑 idempotent init (CREATE IF NOT EXISTS 跳过已存在的)"
  INIT_MODE="migrate"
fi

if su nextjs -s /bin/sh -c "node /app/init-db.mjs" 2>/dev/null; then
  echo "[entrypoint] ✓ init-db.mjs 跑完 (${INIT_MODE}, nextjs)"
else
  echo "[entrypoint] nextjs 跑失败, fallback root..."
  node /app/init-db.mjs
  chown -R nextjs:nodejs /app/data 2>/dev/null || true
  chmod -R 775 /app/data 2>/dev/null || true
fi

# 4) 启动 next.js(继承 USER nextjs)
echo "[entrypoint] 启动 next.js..."
exec node server.js
