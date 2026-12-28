// AI Hunter · M5 P4 P1 完整 (2026-09-02) · advisor 工作台"待办"区段 client component
// 1-click checkbox 标完成: 调 PATCH /api/tasks/[id] 切 status=COMPLETED
// 风格: macOS Golden 视觉层 (.wb3-todo-item / .pri / .body)

"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { EmptyState } from "@/components/ds";

export interface PendingTask {
  id: string;
  title: string;
  priority: number;
  dueDate: string | null;  // ISO string
  candidateName: string | null;
  candidateId: string | null;
}

export function PendingTasksBoard({
  initialTasks,
}: {
  initialTasks: PendingTask[];
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [tasks, setTasks] = useState<PendingTask[]>(initialTasks);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleComplete(taskId: string) {
    if (pendingId) return;  // 防双击
    setError(null);
    setPendingId(taskId);
    // 乐观更新 — 立即从列表移除
    const completed = tasks.find((t) => t.id === taskId);
    setTasks((prev) => prev.filter((t) => t.id !== taskId));
    try {
      const r = await fetch(`/api/tasks/${taskId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "COMPLETED" }),
      });
      if (!r.ok) {
        const data = await r.json().catch(() => ({}));
        throw new Error(data.message || data.error || `HTTP ${r.status}`);
      }
      // 成功后用 startTransition 让 Next.js 在后台重新拉数据 (server component 会刷新)
      startTransition(() => router.refresh());
    } catch (e: any) {
      // 失败回滚乐观更新, 并在页内提示 (不再用浏览器原生 alert)
      if (completed) setTasks((prev) => [completed, ...prev]);
      setError(`标完成失败: ${e?.message ?? String(e)}`);
    } finally {
      setPendingId(null);
    }
  }

  if (tasks.length === 0) {
    return <EmptyState title="暂无待办事项" />;
  }

  const today = new Date(); today.setHours(0, 0, 0, 0);

  return (
    <>
      {error && (
        <div role="alert" className="pg-batch-bar__error">
          {error}
        </div>
      )}
      {tasks.map((t) => {
        const due = t.dueDate ? new Date(t.dueDate) : null;
        const overdue = due && due < today;
        const isToday = due && due.toDateString() === today.toDateString();
        // CSS 只有 .pri.p0 / .p1 / .p2 三档 (高/中/低), 不再生成未定义的 p3
        const priClass = t.priority <= 2 ? "p0" : t.priority <= 5 ? "p1" : "p2";
        const priLabel = t.priority <= 2 ? "高" : t.priority <= 5 ? "中" : "低";
        const isLoading = pendingId === t.id;
        return (
          <div className="wb3-todo-item" key={t.id} style={{ opacity: isLoading ? 0.5 : 1 }}>
            <input
              type="checkbox"
              checked={false}
              disabled={isLoading || !!pendingId}
              onChange={() => handleComplete(t.id)}
              title="点击标完成"
              aria-label={`标记完成: ${t.title}`}
              style={{ cursor: isLoading ? "wait" : "pointer" }}
            />
            <span className={`pri ${priClass}`}>{priLabel}</span>
            <span className="body" style={{ color: overdue ? "var(--danger)" : undefined }}>
              {t.title}
              {t.candidateName && <span className="ptb-meta"> · {t.candidateName}</span>}
              {isToday && <span className="ptb-today">(今日截止)</span>}
              {overdue && <span className="ptb-overdue">(已逾期)</span>}
            </span>
          </div>
        );
      })}
      {isPending && (
        <div className="ptb-syncing">同步中…</div>
      )}
    </>
  );
}
