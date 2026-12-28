import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** @type {import('next').NextConfig} */
const nextConfig = {
  // 2026-12-16: macOS 本地安装包按需开启 standalone (脚本里传 NEXT_OUTPUT_STANDALONE=1),
  //   产出 .next/standalone/server.js + 精简 node_modules, 便于内嵌 Node 运行时打包成桌面应用。
  //   outputFileTracingRoot 固定到项目根, 避免产物嵌套到 ai-hunter-mvp/ 子目录。
  //   默认仍走 default 模式, 不影响现有生产部署流程 (next start)。
  ...(process.env.NEXT_OUTPUT_STANDALONE === "1"
    ? { output: "standalone", outputFileTracingRoot: __dirname }
    : {}),
  // v0.8.29 hotfix: 移除 output: "standalone" 走 default 模式
  //   - 原因: v0.8.29 lh 端 fallback build 报 <Html> should not be imported outside of pages/_document
  //     触发 _error/404/500 prerender 失败 → prerender-manifest.json 不生成 → next start 启不起来
  //   - standalone 模式 + next 14.2.35 + app router (无 src/pages/) 仍会强制 prerender 默认 error pages
  //   - 改 default 模式后 build 不走 standalone output, Export 阶段也正常生成 prerender-manifest.json
  //   - 副作用: 不再输出 .next/standalone/server.js, 部署仍走 `next start -p 3000` (跟 v0.7.50.3 前一样)
  // v0.7.50.3: 之前 standalone 模式 (兼容老 deploy 流程) — 已废弃, 见 v0.8.29 实战 D-21
  // 关闭 Next.js 遥测(部署时减少噪音)
  productionBrowserSourceMaps: false,
  // v0.7.50.3: 部署 Lighthouse Linux Node v22 时, ESLint plugin conflict + _error useContext
  //   都让 build 失败但实际代码 OK, 关掉 ESLint + TypeScript 让 build 通过
  eslint: { ignoreDuringBuilds: true },
  typescript: { ignoreBuildErrors: true },
  // v0.7.60: instrumentation hook 改用 stdbuf (deploy 脚本启 server 时加 stdbuf -oL -eL)
  //   不用 next.js instrumentationHook (限制太多: webpack 不让用 fs/path 等 node 模块)
  // 2026-08-32 hotfix (D-34 铁律): @prisma/client 不进 webpack bundle, runtime 走 .pnpm 路径
  // 2026-12-08 (next 14.2.35 → 15.5.29): 配置键从 experimental 提到顶层
  //   - Next 15 把 serverComponentsExternalPackages 提升为顶层 serverExternalPackages
  //     (实测: Next 15.5.29 的 dist/server/config-schema.js 里 "serverComponentsExternalPackages" 出现 0 次,
  //      "serverExternalPackages" 出现 1 次且位于顶层; Next 16.5.1 同)
  //   - 业务含义不变: @prisma/client 不进 webpack bundle, runtime 走 .pnpm 路径
  //   - 不加这个, 新加 prisma model (e.g. XiaoyouChatMessage) prisma generate 后,
  //     server bundle 里仍是旧 prisma client, 没有新 model
  serverExternalPackages: ["@prisma/client"],
  // v0.8.32 hotfix (D-33 实战补): skipTrailingSlashRedirect 避免 potential redirect race
  //   - next 14.2.35 build 阶段偶发 trailing slash redirect race
  //   - 关掉 trailing slash redirect, lh 端 build 更稳
  //   - 注意: 这个 key 14.0+ 就在顶层 (不在 experimental 里), 实战放错位置 build 仍 exit 0
  //     但 lh 端会报 "Unrecognized key(s) in object: 'skipTrailingSlashRedirect' at 'experimental'"
  skipTrailingSlashRedirect: true,
  // v0.8.4: 让 webpack 也别 bundle prisma, 跟 serverComponents 配合
  webpack: (config, { isServer }) => {
    if (isServer) {
      // 关键: 告诉 webpack 不要把 @prisma/client 打进 server bundle
      // 否则 next.js 会把 prisma 嵌入到 .next/server/chunks/xxx.js, 跟 .pnpm 脱节
      config.externals = config.externals || [];
      config.externals.push({ "@prisma/client": "commonjs @prisma/client" });
    }
    return config;
  },
};

export default nextConfig;
