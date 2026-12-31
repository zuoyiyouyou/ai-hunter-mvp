"use client";

// AI Hunter · 任务列表 (v0.8.18 新增, D2.3 CalDAV 任务双向 #3)
// 范围: 最小化 UI — 列表 + 创建 + 状态切换 + 标记完成
// 2026-12-28 品聘借鉴 #8: 便签分类视图 (我的/关注/共享给我/已完成/全部) + 关注/取消关注
//
// 设计 (维护者 2026-07-30 拍板):
//   1. 简化版 UI, 跟 v0.7.5x Communication 列表风格一致
//   2. 状态过滤 (NEEDS-ACTION / IN-PROCESS / COMPLETED / CANCELLED)
//   3. 候选人也显示 name (给顾问一眼看到是哪个候选人的任务)
//   4. v0.8.19+ 加 CalDAV 同步状态徽章 (本版本不显示, 仅 console.log)

import { useEffect, useState } from "react";

import {
  Banner,
  Button,
  Card,
  CardBody,
  CardHeader,
  DataTable,
  EmptyState,
  Field,
  PageHeader,
  StatTile,
  Tag,
  Toolbar,
} from "@/components/ds";
import type { TagTone } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import { openNativePicker } from "@/lib/datetime-picker";

interface Task {
  id: string;
  title: string;
  description: string | null;
  dueDate: string | null;
  completedAt: string | null;
  priority: number;
  status: "NEEDS-ACTION" | "IN-PROCESS" | "COMPLETED" | "CANCELLED";
  assigneeId: string | null;
  candidateId: string | null;
  ownerId: string;
  externalSyncStatus: string | null;
  createdAt: string;
  updatedAt: string;
  // M5 P4 P1 完整 (2026-09-02): 关联候选人
  candidate?: { id: string; name: string } | null;
  // 2026-12-28 品聘借鉴 #8: 当前用户是否关注 (TaskWatch)
  watchedByMe?: boolean;
}

// 便签分类口径 (对齐品聘便签):
//   mine      我的便签 (ownerId=我 或 assigneeId=我)
//   watching  关注的便签 (我在 TaskWatch 里)
//   shared    共享给我的便签 (assigneeId=我 且 ownerId≠我)
//   completed 已完成 (status=COMPLETED 或 completedAt 非空)
//   all       全部便签 (看得到的; 管理员/老板看全 workspace)
type Scope = "mine" | "watching" | "shared" | "completed" | "all";

const SCOPE_TABS: { key: Scope; label: string }[] = [
  { key: "mine", label: "我的便签" },
  { key: "watching", label: "关注的便签" },
  { key: "shared", label: "共享给我的便签" },
  { key: "completed", label: "已完成" },
  { key: "all", label: "全部便签" },
];

const STATUS_LABELS: Record<Task["status"], { label: string; tone: TagTone }> = {
  "NEEDS-ACTION": { label: "待办", tone: "info" },
  "IN-PROCESS": { label: "进行中", tone: "warn" },
  COMPLETED: { label: "已完成", tone: "ok" },
  CANCELLED: { label: "已取消", tone: "neutral" },
};

const PRIORITY_LABELS: Record<number, string> = {
  1: "P1",
  2: "P2",
  3: "P3",
  5: "P5",
  7: "P7",
  9: "P9",
};

// 优先级只映射语义色调, 不做彩色实心块。
const PRIORITY_TONE: Record<number, TagTone> = {
  1: "danger",
  2: "warn",
  3: "neutral",
  7: "neutral",
};

const PRIORITY_OPTIONS: { value: number; label: string }[] = [
  { value: 1, label: "P1 最高" },
  { value: 2, label: "P2 紧急" },
  { value: 3, label: "P3 高" },
  { value: 5, label: "P5 中 (默认)" },
  { value: 7, label: "P7 低" },
  { value: 9, label: "P9 最低" },
];

const SYNC_LABEL: Record<string, { label: string; tone: TagTone }> = {
  synced: { label: "已同步", tone: "ok" },
  error: { label: "同步失败", tone: "danger" },
  pending: { label: "等待同步", tone: "neutral" },
};

export default function TasksPage() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>("NEEDS-ACTION");
  // 2026-12-28 品聘借鉴 #8: 便签分类默认「我的便签」
  const [scope, setScope] = useState<Scope>("mine");
  // M5 P4 P1 完整 (2026-09-02): 搜索 + 排序
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<"dueDate" | "priority" | "createdAt">("dueDate");
  const [showCreate, setShowCreate] = useState(false);
  // 筛选面板默认收起, 首屏直接看到任务表。
  const [filterOpen, setFilterOpen] = useState(false);
  // 2026-12-31: 删除任务 (后端 DELETE /api/tasks/[id] 早已存在, 界面一直没有入口)
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // 创建表单 state
  const [newTitle, setNewTitle] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newDueDate, setNewDueDate] = useState("");
  const [newPriority, setNewPriority] = useState(5);

  async function loadTasks(scopeArg: Scope = scope) {
    setLoading(true);
    setErr(null);
    try {
      // 按分类 scope 拉任务 (API 侧做便签分类口径过滤), 状态筛选与统计在前端基于当前分类计算
      const r = await fetch(`/api/tasks?scope=${scopeArg}`);
      const data = await r.json();
      if (data.ok) {
        setTasks(data.tasks);
      } else {
        setErr(data.message || "加载失败");
      }
    } catch (e: any) {
      setErr(e?.message || String(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    // M5 P4 P1 (2026-09-02): 从 URL ?status= 同步 (advisor 工作台"全部 →"链接带)
    // 2026-12-28 品聘借鉴 #8: 同时从 URL ?scope= 同步便签分类
    let initialScope: Scope = scope;
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      const qs = url.searchParams.get("status");
      if (qs !== null && qs !== statusFilter) {
        setStatusFilter(qs);
      }
      const qsScope = url.searchParams.get("scope");
      if (qsScope && SCOPE_TABS.some((t) => t.key === qsScope)) {
        initialScope = qsScope as Scope;
        setScope(initialScope);
      }
    }
    loadTasks(initialScope);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function handleStatusFilterChange(value: string) {
    setStatusFilter(value);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.set("status", value);
      window.history.replaceState(null, "", url.toString());
    }
  }

  function handleScopeChange(next: Scope) {
    setScope(next);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.set("scope", next);
      window.history.replaceState(null, "", url.toString());
    }
    loadTasks(next);
  }

  // 2026-12-28 品聘借鉴 #8: 关注 / 取消关注 (TaskWatch 切换)
  async function handleToggleWatch(taskId: string) {
    try {
      const r = await fetch(`/api/tasks/${taskId}/watch`, { method: "POST" });
      const data = await r.json();
      if (data.ok) {
        if (scope === "watching") {
          // 取消关注后该条应从「关注的便签」消失 — 重新拉当前分类
          loadTasks(scope);
        } else {
          setTasks((prev) =>
            prev.map((t) => (t.id === taskId ? { ...t, watchedByMe: Boolean(data.watching) } : t))
          );
        }
      } else {
        setErr(data.message || "关注操作失败");
      }
    } catch (e: any) {
      setErr(e?.message || String(e));
    }
  }

  async function handleCreate() {
    if (!newTitle.trim()) {
      setErr("任务标题必填");
      return;
    }
    try {
      const body: any = {
        title: newTitle.trim(),
        description: newDescription.trim() || undefined,
        priority: newPriority,
      };
      if (newDueDate) body.dueDate = new Date(newDueDate).toISOString();

      const r = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify(body),
      });
      const data = await r.json();
      if (data.ok) {
        setShowCreate(false);
        setNewTitle("");
        setNewDescription("");
        setNewDueDate("");
        setNewPriority(5);
        loadTasks();
      } else {
        setErr(data.message || "创建失败");
      }
    } catch (e: any) {
      setErr(e?.message || String(e));
    }
  }

  async function handleComplete(taskId: string) {
    try {
      const r = await fetch(`/api/tasks/${taskId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ status: "COMPLETED" }),
      });
      const data = await r.json();
      if (data.ok) {
        loadTasks();
      } else {
        setErr(data.message || "标记完成失败");
      }
    } catch (e: any) {
      setErr(e?.message || String(e));
    }
  }

  async function handleStart(taskId: string) {
    try {
      const r = await fetch(`/api/tasks/${taskId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ status: "IN-PROCESS" }),
      });
      const data = await r.json();
      if (data.ok) loadTasks();
    } catch (e: any) {
      setErr(e?.message || String(e));
    }
  }

  // 2026-12-31: 删除任务 — 二次确认后调 DELETE /api/tasks/[id]
  //   权限口径与后端一致: 只有任务创建人 / 老板 / 管理员能删, 其他人返回 403
  async function handleDelete(taskId: string, title: string) {
    if (typeof window !== "undefined" && !window.confirm(`确定删除任务「${title}」？删除后不可恢复。`)) return;
    setDeletingId(taskId);
    setErr(null);
    try {
      const r = await fetch(`/api/tasks/${taskId}`, {
        method: "DELETE",
        credentials: "same-origin",
      });
      const data = await r.json().catch(() => null);
      if (!r.ok || !data?.ok) {
        setErr(
          data?.message ||
            (r.status === 403 ? "只有任务创建人、老板或管理员可以删除这条任务" : `删除失败 (${r.status})`),
        );
        return;
      }
      setTasks((prev) => prev.filter((x) => x.id !== taskId));
      loadTasks();
    } catch (e: any) {
      setErr(e?.message || "删除失败");
    } finally {
      setDeletingId(null);
    }
  }

  // M5 P4 P1 (2026-09-02): 客户端搜索 + 排序 + 状态筛选
  const filteredTasks = (() => {
    let arr = tasks;
    // completed 分类自带「已完成」口径 (status=COMPLETED 或 completedAt 非空), 不再叠加状态筛选
    if (statusFilter && scope !== "completed") {
      arr = arr.filter((t) => t.status === statusFilter);
    }
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      arr = arr.filter((t) =>
        t.title.toLowerCase().includes(q) ||
        (t.candidate?.name ?? "").toLowerCase().includes(q) ||
        (t.description ?? "").toLowerCase().includes(q)
      );
    }
    const sorted = [...arr];
    if (sortBy === "dueDate") {
      sorted.sort((a, b) => {
        if (!a.dueDate && !b.dueDate) return 0;
        if (!a.dueDate) return 1;
        if (!b.dueDate) return -1;
        return new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime();
      });
    } else if (sortBy === "priority") {
      sorted.sort((a, b) => a.priority - b.priority);
    } else {
      sorted.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    }
    return sorted;
  })();

  // 5 状态统计 (M5 P4 P1)
  const stats = {
    total: tasks.length,
    "NEEDS-ACTION": tasks.filter((t) => t.status === "NEEDS-ACTION").length,
    "IN-PROCESS": tasks.filter((t) => t.status === "IN-PROCESS").length,
    COMPLETED: tasks.filter((t) => t.status === "COMPLETED").length,
    CANCELLED: tasks.filter((t) => t.status === "CANCELLED").length,
  };

  const activeFilterCount =
    (scope !== "mine" ? 1 : 0) +
    (statusFilter !== "NEEDS-ACTION" && scope !== "completed" ? 1 : 0) +
    (sortBy !== "dueDate" ? 1 : 0);

  return (
    <div className="pg-page">
      <PageHeader
        title="任务列表"
        description="跟进候选人的待办事项, 支持按状态筛选与截止时间排序"
        actions={
          <Button variant="primary" onClick={() => setShowCreate(true)} icon={<Icon name="plus" size={16} />}>
            新建任务
          </Button>
        }
      />

      {/* 2026-12-28 品聘借鉴 #8: 便签分类视图 */}
      <div className="pg-tabs pg-mb-4" role="tablist" aria-label="便签分类">
        {SCOPE_TABS.map((tab) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={scope === tab.key}
            className={`pg-tab ${scope === tab.key ? "pg-tab--on" : ""}`}
            onClick={() => handleScopeChange(tab.key)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <Toolbar
        left={
          <>
            <div className="pg-search">
              <Icon name="search" size={14} />
              <input
                type="text"
                placeholder="搜索标题 / 候选人 / 描述"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="搜索任务"
              />
            </div>
            <Button
              variant="default"
              size="sm"
              onClick={() => setFilterOpen((v) => !v)}
              aria-expanded={filterOpen}
              icon={<Icon name="filter" size={14} />}
            >
              筛选{activeFilterCount > 0 ? ` ${activeFilterCount}` : ""}
            </Button>
          </>
        }
      />

      {filterOpen && (
        <div className="pg-filter pg-mb-4">
          {scope !== "completed" && (
            <div className="pg-filter__field">
              <Field label="状态">
                <select
                  className="ds-field__control"
                  value={statusFilter}
                  onChange={(e) => handleStatusFilterChange(e.target.value)}
                >
                  <option value="NEEDS-ACTION">待办</option>
                  <option value="IN-PROCESS">进行中</option>
                  <option value="COMPLETED">已完成</option>
                  <option value="CANCELLED">已取消</option>
                  <option value="">全部</option>
                </select>
              </Field>
            </div>
          )}
          <div className="pg-filter__field">
            <Field label="排序">
              <select
                className="ds-field__control"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as "dueDate" | "priority" | "createdAt")}
              >
                <option value="dueDate">按截止日期</option>
                <option value="priority">按优先级</option>
                <option value="createdAt">按创建时间</option>
              </select>
            </Field>
          </div>
        </div>
      )}

      {/* 5 状态统计条 (M5 P4 P1) */}
      <div className="pg-stat-row pg-mb-4">
        <StatTile label="总数" value={stats.total} accent />
        <StatTile label="待办" value={stats["NEEDS-ACTION"]} tone="info" />
        <StatTile label="进行中" value={stats["IN-PROCESS"]} tone="warn" />
        <StatTile label="已完成" value={stats.COMPLETED} tone="ok" />
        <StatTile label="已取消" value={stats.CANCELLED} />
        {search && (
          <StatTile
            label="搜索匹配"
            value={filteredTasks.length}
            hint={`共 ${stats.total} 条`}
            tone="info"
          />
        )}
      </div>

      {err && (
        <Banner tone="danger" icon={<Icon name="x-circle" size={16} />} className="pg-mb-4">
          {err}
        </Banner>
      )}

      {/* 创建表单 */}
      {showCreate && (
        <Card className="pg-mb-4">
          <CardHeader title="新建任务" />
          <CardBody>
            <div className="pg-stack">
              <Field label="任务标题" required>
                <input
                  className="ds-field__control"
                  placeholder="任务标题 (必填)"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                />
              </Field>
              <Field label="详细描述" aside="选填">
                <textarea
                  className="ds-field__control"
                  placeholder="详细描述 (可选)"
                  value={newDescription}
                  onChange={(e) => setNewDescription(e.target.value)}
                  rows={2}
                />
              </Field>
              <div className="pg-form-grid">
                <Field label="截止时间" aside="选填">
                  <input
                    className="ds-field__control"
                    type="datetime-local"
                    value={newDueDate}
                    onChange={(e) => setNewDueDate(e.target.value)}
                    onClick={(e) => openNativePicker(e.currentTarget)}
                  />
                </Field>
                <Field label="优先级">
                  <select
                    className="ds-field__control"
                    value={newPriority}
                    onChange={(e) => setNewPriority(Number(e.target.value))}
                  >
                    {PRIORITY_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <div className="pg-row pg-row--end">
                <Button variant="default" onClick={() => setShowCreate(false)}>
                  取消
                </Button>
                <Button variant="primary" onClick={handleCreate}>
                  创建
                </Button>
              </div>
            </div>
          </CardBody>
        </Card>
      )}

      {loading ? (
        <div className="pg-loading">加载中...</div>
      ) : filteredTasks.length === 0 ? (
        <EmptyState
          icon={<Icon name="inbox" size={24} />}
          title={search ? `无匹配 "${search}" 的任务` : "暂无任务"}
          description={
            scope === "completed"
              ? "暂无已完成的便签"
              : statusFilter
                ? `暂无${STATUS_LABELS[statusFilter as Task["status"]]?.label || statusFilter}任务`
                : "点击右上角新建任务"
          }
          action={
            !search ? (
              <Button variant="primary" onClick={() => setShowCreate(true)}>
                新建任务
              </Button>
            ) : undefined
          }
        />
      ) : (
        <DataTable
          head={
            <>
              <th>状态</th>
              <th>优先级</th>
              <th>任务</th>
              <th>候选人</th>
              <th>截止时间</th>
              <th>操作</th>
            </>
          }
          footer={<>共 {filteredTasks.length} 条</>}
        >
          {filteredTasks.map((t) => {
            const statusInfo = STATUS_LABELS[t.status];
            const priorityLabel = PRIORITY_LABELS[t.priority] || `P${t.priority}`;
            const priorityTone = PRIORITY_TONE[t.priority] || "neutral";
            const sync = t.externalSyncStatus ? SYNC_LABEL[t.externalSyncStatus] : null;
            return (
              <tr key={t.id}>
                <td data-label="状态">
                  <Tag tone={statusInfo.tone} size="sm">
                    {statusInfo.label}
                  </Tag>
                </td>
                <td data-label="优先级">
                  <Tag tone={priorityTone} size="sm">
                    {priorityLabel}
                  </Tag>
                </td>
                <td data-label="任务">
                  <div className="pg-task__title">{t.title}</div>
                  {t.description && <div className="pg-muted">{t.description}</div>}
                  <div className="pg-tasks__meta">
                    {t.dueDate && (
                      <span>
                        <Icon name="calendar" size={12} />
                        截止 {new Date(t.dueDate).toLocaleString("zh-CN")}
                      </span>
                    )}
                    {t.completedAt && (
                      <span>
                        <Icon name="check-circle" size={12} />
                        完成于 {new Date(t.completedAt).toLocaleString("zh-CN")}
                      </span>
                    )}
                    {sync && (
                      <span>
                        <Icon name="sync" size={12} />
                        {sync.label}
                      </span>
                    )}
                    {t.watchedByMe && (
                      <span>
                        <Icon name="eye" size={12} />
                        已关注
                      </span>
                    )}
                  </div>
                </td>
                <td data-label="候选人">{t.candidate ? t.candidate.name : "—"}</td>
                <td data-label="截止时间">
                  {t.dueDate ? new Date(t.dueDate).toLocaleString("zh-CN") : "—"}
                </td>
                <td data-label="操作">
                  <div className="pg-tasks__row-actions">
                    {t.status === "NEEDS-ACTION" && (
                      <Button variant="default" size="sm" onClick={() => handleStart(t.id)}>
                        开始
                      </Button>
                    )}
                    {(t.status === "NEEDS-ACTION" || t.status === "IN-PROCESS") && (
                      <Button variant="primary" size="sm" onClick={() => handleComplete(t.id)}>
                        完成
                      </Button>
                    )}
                    <Button variant="default" size="sm" onClick={() => handleToggleWatch(t.id)}>
                      {t.watchedByMe ? "取消关注" : "关注"}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleDelete(t.id, t.title)}
                      disabled={deletingId === t.id}
                      title="删除这条任务（不可恢复）"
                    >
                      {deletingId === t.id ? "删除中..." : "删除"}
                    </Button>
                  </div>
                </td>
              </tr>
            );
          })}
        </DataTable>
      )}
    </div>
  );
}
