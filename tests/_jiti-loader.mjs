// Jiti loader for .mjs test files - allows dynamic import of .ts modules
import { createJiti } from "./node_modules/.pnpm/jiti@1.21.7/node_modules/jiti/lib/index.js";

const jiti = createJiti(import.meta.url, {
  interopDefault: true,
  esmResolve: true,
  cache: false,
});

// 暴露 jiti 给测试文件用
globalThis.__jiti = jiti;
