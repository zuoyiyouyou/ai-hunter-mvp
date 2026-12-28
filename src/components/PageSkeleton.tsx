// 通用路由级加载骨架 (v0.9.0 整改)
//   - 用于 app/**/loading.tsx, 替代各页各自为政的白屏等待
//   - 颜色全部走 globals.css 的 CSS 变量, 不硬编码色值
//   - 服务端组件, 无客户端 JS 成本

interface PageSkeletonProps {
  /** 骨架变体: table=列表表格页, board=看板页, form=表单/详情页 */
  variant?: "table" | "board" | "form";
  /** 骨架行数 (table/form 变体用) */
  rows?: number;
}

function SkeletonBlock({ className }: { className: string }) {
  return <div className={`animate-pulse rounded bg-[var(--ds-divider)] ${className}`} />;
}

export default function PageSkeleton({ variant = "table", rows = 8 }: PageSkeletonProps) {
  return (
    <div className="p-6" aria-busy="true" aria-label="页面加载中">
      {/* 页头骨架 */}
      <div className="mb-6 flex items-center justify-between">
        <div className="space-y-2">
          <SkeletonBlock className="h-5 w-40" />
          <SkeletonBlock className="h-3 w-64" />
        </div>
        <SkeletonBlock className="h-8 w-24" />
      </div>

      {variant === "table" && (
        <div className="space-y-3">
          {/* 筛选栏 */}
          <div className="flex gap-3">
            <SkeletonBlock className="h-9 w-56" />
            <SkeletonBlock className="h-9 w-32" />
            <SkeletonBlock className="h-9 w-32" />
          </div>
          {/* 表格行 */}
          <div className="rounded-lg border border-[var(--ds-border)] bg-[var(--ds-surface)] p-4">
            {Array.from({ length: rows }).map((_, i) => (
              <div key={i} className="flex items-center gap-4 py-3">
                <SkeletonBlock className="h-4 w-28" />
                <SkeletonBlock className="h-4 flex-1" />
                <SkeletonBlock className="h-4 w-20" />
                <SkeletonBlock className="h-4 w-16" />
              </div>
            ))}
          </div>
        </div>
      )}

      {variant === "board" && (
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          {Array.from({ length: 4 }).map((_, col) => (
            <div key={col} className="rounded-lg border border-[var(--ds-border)] bg-[var(--ds-surface)] p-3">
              <SkeletonBlock className="mb-3 h-4 w-20" />
              <div className="space-y-2">
                {Array.from({ length: 3 }).map((_, card) => (
                  <SkeletonBlock key={card} className="h-20 w-full" />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {variant === "form" && (
        <div className="max-w-2xl space-y-4 rounded-lg border border-[var(--ds-border)] bg-[var(--ds-surface)] p-6">
          {Array.from({ length: rows }).map((_, i) => (
            <div key={i} className="space-y-2">
              <SkeletonBlock className="h-3 w-24" />
              <SkeletonBlock className="h-9 w-full" />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
