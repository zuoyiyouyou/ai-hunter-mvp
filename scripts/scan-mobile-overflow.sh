#!/bin/bash
# 2026-12-11: 凭据不再硬编码 (旧密码曾在 git 历史里) —— 从本机私有 env 读
if [ -f "$HOME/.ai-hunter/.env" ]; then
  set -a; . "$HOME/.ai-hunter/.env"; set +a
fi
ADMIN_PHONE="${ADMIN_PHONE:-$AI_HUNTER_PHONE}"
ADMIN_PASSWORD="${ADMIN_PASSWORD:-$AI_HUNTER_PASSWORD}"
# 移动端横向溢出扫描: 逐个路由在 390x844 下找溢出元素
# 用法: bash scripts/scan-mobile-overflow.sh <路由文件> <输出文件>
set -u
ROUTES_FILE="${1:-/tmp/prod-routes.txt}"
OUT="${2:-/tmp/mobile-overflow.txt}"
BASE="https://aihunter.example.com"
JAR=/tmp/prod-verify-jar.txt

CODE=$(curl -s -o /dev/null -w '%{http_code}' -c "$JAR" -X POST "$BASE/api/auth/login" \
  -H 'Content-Type: application/json' -d "{\"phone\":\"${ADMIN_PHONE}\",\"password\":\"${ADMIN_PASSWORD}\"}")
echo "login_http=$CODE"
[ "$CODE" = "200" ] || { echo "登录失败"; exit 1; }

agent-browser set viewport 390 844 >/dev/null 2>&1
agent-browser open "$BASE/" >/dev/null 2>&1
while IFS=$'\t' read -r domain flag path secure exp name val; do
  case "$domain" in "#HttpOnly_"*) domain="${domain#\#HttpOnly_}";; esac
  [ "$flag" = "TRUE" ] || [ "$flag" = "FALSE" ] || continue
  [ -z "$name" ] && continue
  [ -z "$val" ] && continue
  agent-browser cookies set "$name" "$val" --url "$BASE" --path "$path" >/dev/null 2>&1
done < "$JAR"

: > "$OUT"
OK=0; OVF=0
while IFS= read -r r; do
  [ -z "$r" ] && continue
  agent-browser open "$BASE$r" >/dev/null 2>&1
  agent-browser wait --load networkidle >/dev/null 2>&1
  sleep 1
  RES=$(agent-browser eval --stdin 2>/dev/null <<'JS' | tr -d '"' | sed 's/\\n/ /g'
(() => {
  const d = document.documentElement;
  if (d.scrollWidth <= d.clientWidth + 1) return 'OK';
  const list = [];
  document.querySelectorAll('*').forEach(e => {
    const r = e.getBoundingClientRect();
    if (r.width > 0 && r.right > d.clientWidth + 1) {
      list.push(e.tagName + '.' + ((e.className||'').toString().split(' ').filter(Boolean)[0]||'-') + '@' + Math.round(r.right));
    }
  });
  return 'OVF ' + d.scrollWidth + '/' + d.clientWidth + ' | ' + list.slice(0,6).join(', ');
})()
JS
)
  if [ "${RES:0:3}" = "OVF" ]; then
    echo "△ $r  $RES" >> "$OUT"
    echo "△ $r  $RES"
    OVF=$((OVF+1))
  else
    echo "  $r  ok" >> "$OUT"
    OK=$((OK+1))
  fi
done < "$ROUTES_FILE"

echo ""
echo "移动端通过: $OK    溢出: $OVF"
echo "明细: $OUT"
