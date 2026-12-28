// 通用 test runner - 加载 .env, 配置 jiti 跑 TS, 然后用 node:test
import { register } from "node:module";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");

// 加载 .env.local
for (const line of readFileSync(path.join(PROJECT_ROOT, ".env.local"), "utf-8").split("\n")) {
  const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
}

const require = createRequire(import.meta.url);
const jiti = require(path.join(PROJECT_ROOT, "node_modules/.pnpm/jiti@1.21.7/node_modules/jiti"))(PROJECT_ROOT, {
  interopDefault: true,
  esmResolve: true,
  cache: false,
  alias: {
    "@": path.join(PROJECT_ROOT, "src"),
  },
});

// 同时注册 hook (让 .ts 文件可被 import)
jiti.register();

console.log("[test-runner] jiti registered with @ alias -> src/");
