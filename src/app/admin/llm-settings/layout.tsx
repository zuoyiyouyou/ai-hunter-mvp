// AI Hunter · LLM 面板 layout (v0.7.7 简化)
// v0.7.6 之前: 本 layout 自己鉴权 (header > cookie > 兜底), 跟 /admin/llm-settings 一致
// v0.7.7: 鉴权已提到 /admin/layout.tsx (整个 /admin 目录统一鉴权), 本 layout 只透传 children
// 留 layout 占位: 未来给 LLM 面板加专属导航/面包屑时再扩展

export const dynamic = "force-dynamic";

export default function LLMSettingsLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
