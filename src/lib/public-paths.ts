// 公开路径(不套 AppShell 骨架)—— 单一来源。
//
// 这里必须只有一份: 之前 layout.tsx 的 PUBLIC_PATHS 里有 /forgot-password,
// 而 RootShell.tsx 的判断里没有, 结果"忘记密码"页会顶着侧边栏显示,
// 和登录页 / 改密页的全屏风格不一致。两处各写一份必然漂移, 所以抽到这里。

export const PUBLIC_PATHS = new Set([
  "/login",
  "/change-password",
  "/forgot-password", // 忘记密码自助重置 (2026-11-25)
  "/jobs", // 公开朋友圈招聘链接 (T3.4)
]);

/** 该路径是否走全屏公开页(无侧栏 / 顶栏) */
export function isPublicPath(pathname: string): boolean {
  // 2026-12-11: 根路径 "/" **不再**当公开页。
  //   原来这里把 "/" 排除在 AppShell 之外 ⇒ 首页工作台没有侧栏、没有顶栏,
  //   变成一个"进得去出不来"的死胡同 (维护者 12-11 反馈: 缺一个返回工作台的入口)。
  //   "/" 现在照常套 AppShell ⇒ 有侧栏、有顶栏、有全局搜索。
  if (PUBLIC_PATHS.has(pathname)) return true;
  // /jobs/<token> 这类带参数的公开路径
  if (pathname.startsWith("/jobs/")) return true;
  return false;
}
