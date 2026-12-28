// Jiti 助手 - 让测试文件能用 jiti 加载 TS 模块, 支持 @ alias
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, "..");

// 加载 .env.local
for (const line of readFileSync(path.join(PROJECT_ROOT, ".env.local"), "utf-8").split("\n")) {
  const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
}

const require = createRequire(import.meta.url);

let _jiti = null;
export function getJiti() {
  if (!_jiti) {
    _jiti = require(path.join(PROJECT_ROOT, "node_modules/.pnpm/jiti@1.21.7/node_modules/jiti"))(PROJECT_ROOT, {
      interopDefault: true,
      esmResolve: true,
      cache: false,
      alias: {
        "@": path.join(PROJECT_ROOT, "src"),
      },
    });
  }
  return _jiti;
}

// 加载 TS 模块的辅助函数
export async function loadTsModule(relativePath) {
  const jiti = getJiti();
  return jiti.import(path.join(PROJECT_ROOT, relativePath));
}
