# AI Hunter · Next.js 14 production Dockerfile
# 多阶段构建,镜像 ~200MB
# 入口: node server.js (port 3000)

# ===== 阶段 1: deps =====
# 用 Debian bookworm-slim 不用 alpine,因为 prisma 4.x 在 alpine 上需要 libssl 1.1(alpine 3.18+ 只有 openssl 3)
# bookworm-slim 自带 libssl 3,prisma 4.16 默认 binary target debian-openssl-3.0.x 原生支持
FROM node:22-bookworm-slim AS deps
RUN corepack enable && corepack prepare pnpm@latest --activate
# 配 pnpm 国内 mirror(registry.npmjs.org 在国内 GFW 限速,error 23 connection reset)
RUN pnpm config set registry https://registry.npmmirror.com
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
# 忽略 postinstall 脚本,Prisma 留到 runtime 阶段
RUN pnpm install --frozen-lockfile --ignore-scripts

# ===== 阶段 2: builder =====
FROM node:22-bookworm-slim AS builder
RUN corepack enable && corepack prepare pnpm@latest --activate
# 同上,builder 阶段也用国内 mirror(虽然 node_modules 复用,但 prisma 拉 engine binary 也走 npm)
RUN pnpm config set registry https://registry.npmmirror.com
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# 关键:prisma generate 必须在 build 之前跑,否则 Next.js build worker
# import @prisma/client 时会找不到生成的 client (node_modules/.prisma/client/ 是空目录)
# deps 阶段用了 --ignore-scripts 跳过 postinstall,这里手动跑一次
ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_ENV=production
RUN pnpm prisma generate
RUN pnpm build

# ===== 阶段 3: runner (最终镜像) =====
FROM node:22-bookworm-slim AS runner
# **国内 apt 源替代默认 deb.debian.org** (deb.debian.org 在腾讯云 GFW 限速 16kB/s 拉 18MB 18 分钟)
# mirrors.aliyun.com 国内 CDN 1MB/s+, 同样 18MB 18 秒
RUN sed -i 's|deb.debian.org|mirrors.aliyun.com|g' /etc/apt/sources.list.d/debian.sources 2>/dev/null && \
    sed -i 's|security.debian.org|mirrors.aliyun.com|g' /etc/apt/sources.list.d/debian.sources 2>/dev/null && \
    cat /etc/apt/sources.list.d/debian.sources | head -5

# 临时加 Debian 11 bullseye 源装 libssl1.1(prisma 4.x 所有 binary 都是用 openssl 1.1 编译的
# 即使 binaryTargets 加了 debian-openssl-3.0.x,运行时仍要 libssl.so.1.1 系统库)
# bookworm 只有 openssl 3,装 bullseye 源拿到 libssl1.1,装完立即移除(避免污染主源)
# 用 mirrors.aliyun.com 国内 CDN 拉 bullseye (之前用 deb.debian.org 拉不到 InRelease 改用 HTTP)
RUN echo "deb http://mirrors.aliyun.com/debian/ bullseye main" > /etc/apt/sources.list.d/bullseye-temp.list && \
    echo "deb http://mirrors.aliyun.com/debian-security bullseye-security main" >> /etc/apt/sources.list.d/bullseye-temp.list && \
    apt-get update && \
    apt-get install -y --no-install-recommends libssl1.1 && \
    rm /etc/apt/sources.list.d/bullseye-temp.list && \
    apt-get update && \
    apt-get clean && \
    rm -rf /var/lib/apt/lists/*

# 安装 lark-cli v1.0.69 (D1 #9 飞书日历 API 需要)
# v0.7.2: 改用 gh-proxy + GitHub fallback 直接下 binary, 不再走 @larksuite/cli npm postinstall
# 历史坑: postinstall 走 npmmirror 拉 binary 失败 (npmmirror 没 lark-cli binary 镜像)
#         留下 broken symlink /usr/local/bin/lark-cli → ../lib/node_modules/@larksuite/cli/scripts/run.js (target 不存在)
#         docker exec lark-cli 报 "executable file not found in $PATH"
# 修法: 从 GitHub release 直接下 lark-cli-1.0.69-linux-amd64.tar.gz (~11.5MB)
#       gh-proxy.com 国内加速, 维护者腾讯云服务器实测 0.93s 下完 11.5MB
#       GitHub 直连 / moeyy / gitmirror 三个 fallback 应对 gh-proxy 不稳
RUN set +e && \
    apt-get update && \
    apt-get install -y --no-install-recommends curl ca-certificates && \
    : > /tmp/lark-cli.tar.gz && \
    for URL in \
      "https://gh-proxy.com/https://github.com/larksuite/cli/releases/download/v1.0.69/lark-cli-1.0.69-linux-amd64.tar.gz" \
      "https://github.com/larksuite/cli/releases/download/v1.0.69/lark-cli-1.0.69-linux-amd64.tar.gz" \
      "https://github.moeyy.xyz/https://github.com/larksuite/cli/releases/download/v1.0.69/lark-cli-1.0.69-linux-amd64.tar.gz" \
      "https://hub.gitmirror.com/https://github.com/larksuite/cli/releases/download/v1.0.69/lark-cli-1.0.69-linux-amd64.tar.gz"; do \
      echo "==> Trying lark-cli from: $URL"; \
      if curl -fsSL --connect-timeout 15 --max-time 180 "$URL" -o /tmp/lark-cli.tar.gz; then \
        SIZE=$(stat -c %s /tmp/lark-cli.tar.gz 2>/dev/null || echo 0); \
        echo "    Downloaded ${SIZE} bytes"; \
        if [ "$SIZE" -ge 11000000 ]; then \
          echo "    ✅ size OK, break"; \
          break; \
        fi; \
      fi; \
    done && \
    SIZE=$(stat -c %s /tmp/lark-cli.tar.gz) && \
    if [ "$SIZE" -lt 11000000 ]; then \
      echo "❌ ERROR: lark-cli tar.gz size ${SIZE} bytes < 11MB, all 4 mirrors failed" && exit 1; \
    fi && \
    tar xzf /tmp/lark-cli.tar.gz -C /usr/local/bin/ lark-cli && \
    chmod +x /usr/local/bin/lark-cli && \
    rm -f /tmp/lark-cli.tar.gz && \
    echo "==> lark-cli installed:" && \
    lark-cli --version && \
    apt-get clean && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

# 创建非 root 用户
RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 nextjs

# 复制 standalone 输出 (含 server.js + node_modules 精简版)
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
# 复制静态资源
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
# 复制 public 目录
COPY --from=builder --chown=nextjs:nodejs /app/public ./public
# 注意:prisma client 已经被 .next/standalone 包含(Next.js 自动追踪运行时依赖)
# 不需要手动 COPY node_modules/.prisma 和 node_modules/@prisma (而且 pnpm 把 .prisma 隔离在 .pnpm/ 嵌套里,路径不对)

USER root
# 复制 init-db 脚本(走 node:22 内置 node:sqlite,无 prisma CLI 依赖)
# 放在 /app/init-db.mjs,首次启动时由 docker-entrypoint.sh 跑
COPY --from=builder /app/scripts/init-db.mjs /app/init-db.mjs
# 复制 entrypoint 脚本
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

EXPOSE 3000

# 健康检查(用 node 原生 http,bookworm-slim 没有 wget/curl)
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "require('http').get('http://localhost:3000/', r => process.exit(r.statusCode < 400 ? 0 : 1)).on('error', () => process.exit(1))"

# 入口:docker-entrypoint.sh 会做 (1) 准备 /app/data + /app/uploads 目录和权限
# (2) 如果 db 不存在跑 init-db.mjs (3) exec node server.js
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "server.js"]
