// AI Hunter Prisma Client 单例
// 防止 Next.js dev 模式下 HMR 重复创建 PrismaClient
//
// v0.8.4: 关键! 用 eval('require') 逃过 webpack 静态分析
//   - next.js 14 standalone 模式下, webpack 会把 @prisma/client inline 进 .next/server/chunks/xxx.js
//   - 这导致 prisma generate 后的新 model (e.g. XiaoyouChatMessage) 不在 bundle 里
//   - eval('require') 走运行时 require, 路径是 .pnpm/@prisma+client, 跟 prisma generate 同步
//   - 这是 next.js 14 + prisma 集成经典踩坑, 任何新加 prisma model 都得这样改

// eslint-disable-next-line no-eval
// 2026-11-26 修正: 这个模块一旦被 webpack 打进**客户端** chunk, 浏览器里
// eval('require') 会抛 ReferenceError: require is not defined,
// 进而在客户端触发 React #423(整块重渲染)。实测 /post-hire 就是这样:
// 它是 client 组件, 经 follow-up-scripts → llm → llm-pool 间接引到了这里。
// 这里加 try/catch: 服务端行为完全不变, 浏览器里退化成 undefined 不再炸。
const dynamicRequire: NodeRequire | undefined = (() => {
  try {
    // eslint-disable-next-line no-eval
    return eval('require');
  } catch {
    return undefined;
  }
})();

if (!dynamicRequire) {
  // 客户端包里不该走到这里(prisma 只在服务端用); 明确报错好过静默 undefined
  throw new Error(
    "[prisma] 该模块被引入到了客户端环境。请检查 import 链, 不要让 client 组件间接引到 @/lib/prisma。",
  );
}

const { PrismaClient } = dynamicRequire('@prisma/client') as {
  PrismaClient: new (options?: any) => any;
};

const globalForPrisma = global as unknown as { prisma: any | undefined };

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
