"use client";

// AI Hunter · 手动提醒客户端交互 (2026-12-28 品聘借鉴第 3 项)
//
// 负责增删改: 新建 / 编辑 / 标记完成(取消完成) / 删除, 全部走 /api/reminders*。
// 首屏数据由服务端组件 ManualReminders 读 prisma 后传入 initialReminders;
// 每次变更成功后用 GET /api/reminders?scope=all 重新拉取, 再按当前 tab 在本地过滤。
// 与 API 相同的可见范围口径:
//   我的提醒   = 指派给我 (assigneeId=我) 或 我创建给自己 (ownerId=我 且 assigneeId 空)
//   别人的提醒 = 我创建并指派给别人的 (ownerId=我 且 assigneeId 非空且不是自己)
//   所有提醒   = admin/boss 看 workspace 全部; 其他角色只看自己相关
// 操作权限: admin 可全权; 其余仅创建者 / 被指派人可改删 (接口侧同样校验)
// 规范: 只用设计系统组件与工具类, 无内联 style / 无硬编码色值 / 无 emoji。

import { useMemo, useState, type FormEvent } from "react";
import {
  Banner,
  Button,
  Card,
  CardBody,
  CardHeader,
  DataTable,
  EmptyState,
  Field,
  Input,
  Select,
  Tag,
} from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import {
  REMINDER_CATEGORIES,
  REMINDER_CATEGORY_LABEL,
  REMINDER_CATEGORY_TONE,
  REMINDER_SCOPES,
  REMINDER_TARGET_TYPES,
  REMINDER_TARGET_TYPE_LABEL,
  type ReminderScopeKey,
} from "@/lib/reminder-categories";

export type ReminderRow = {
  id: string;
  title: string;
  category: string;
  note?: string | null;
  remindAt: string;
  targetType?: string | null;
  targetId?: string | null;
  targetName?: string | null;
  ownerId: string;
  ownerName?: string | null;
  assigneeId?: string | null;
  assigneeName?: string | null;
  completedAt?: string | null;
  completedById?: string | null;
};

export type UserOption = {
  id: string;
  name: string;
  role?: string | null;
};

type FormState = {
  id: string | null;
  title: string;
  category: string;
  remindAt: string;
  targetType: string;
  targetName: string;
  assigneeId: string;
  note: string;
};

const EMPTY_FORM: FormState = {
  id: null,
  title: "",
  category: "other",
  remindAt: "",
  targetType: "",
  targetName: "",
  assigneeId: "",
  note: "",
};

function pad2(n: number): string {
  return n < 10 ? "0" + n : String(n);
}

/** ISO 字符串 → datetime-local 输入框的本地时间值 YYYY-MM-DDTHH:mm */
function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 提醒时间展示: YYYY-MM-DD HH:mm */
function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 三类筛选口径 (与 /api/reminders 的 scopeWhere 一致) */
function matchesScope(r: ReminderRow, scope: ReminderScopeKey, meId: string, isManager: boolean): boolean {
  if (scope === "others") return r.ownerId === meId && !!r.assigneeId && r.assigneeId !== meId;
  if (scope === "all") return isManager ? true : r.ownerId === meId || r.assigneeId === meId;
  return r.assigneeId === meId || (r.ownerId === meId && !r.assigneeId);
}

const CATEGORY_OPTIONS = REMINDER_CATEGORIES.map((c) => ({ value: c.key, label: c.label }));
const TARGET_TYPE_OPTIONS = REMINDER_TARGET_TYPES.map((t) => ({ value: t.value, label: t.label }));

export function ManualRemindersClient({
  initialReminders,
  users,
  currentUserId,
  isManager,
  isAdmin,
}: {
  initialReminders: ReminderRow[];
  users: UserOption[];
  currentUserId: string;
  isManager: boolean;
  isAdmin: boolean;
}) {
  const [reminders, setReminders] = useState<ReminderRow[]>(initialReminders);
  const [scope, setScope] = useState<ReminderScopeKey>("mine");
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const counts = useMemo(
    () => ({
      mine: reminders.filter((r) => matchesScope(r, "mine", currentUserId, isManager)).length,
      others: reminders.filter((r) => matchesScope(r, "others", currentUserId, isManager)).length,
      all: reminders.filter((r) => matchesScope(r, "all", currentUserId, isManager)).length,
    }),
    [reminders, currentUserId, isManager],
  );

  const now = Date.now();

  const visible = useMemo(() => {
    const list = reminders.filter((r) => matchesScope(r, scope, currentUserId, isManager));
    return [...list].sort((a, b) => {
      const ac = a.completedAt ? 1 : 0;
      const bc = b.completedAt ? 1 : 0;
      if (ac !== bc) return ac - bc;
      return new Date(a.remindAt).getTime() - new Date(b.remindAt).getTime();
    });
  }, [reminders, scope, currentUserId, isManager]);

  const assigneeOptions = useMemo(
    () => [
      { value: "", label: "自己（不指派）" },
      ...users.filter((u) => u.id !== currentUserId).map((u) => ({ value: u.id, label: u.name })),
    ],
    [users, currentUserId],
  );

  const scopeHint =
    scope === "mine"
      ? "指派给我，或我创建给自己（未指派）的提醒"
      : scope === "others"
        ? "我创建并指派给同事的提醒"
        : isManager
          ? "当前 workspace 的全部提醒（管理员 / 老板可见）"
          : "与我相关的全部提醒（我创建的 + 指派给我的）";

  async function reloadAll() {
    try {
      const res = await fetch("/api/reminders?scope=all", { credentials: "same-origin" });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok && Array.isArray(data.reminders)) {
        setReminders(data.reminders as ReminderRow[]);
      }
    } catch {
      /* 保留当前列表 */
    }
  }

  function openCreate() {
    setForm(EMPTY_FORM);
    setError(null);
    setFormOpen(true);
  }

  function closeForm() {
    setForm(EMPTY_FORM);
    setFormOpen(false);
  }

  function startEdit(r: ReminderRow) {
    setForm({
      id: r.id,
      title: r.title,
      category: r.category || "other",
      remindAt: toLocalInput(r.remindAt),
      targetType: r.targetType || "",
      targetName: r.targetName || "",
      assigneeId: r.assigneeId && r.assigneeId !== currentUserId ? r.assigneeId : "",
      note: r.note || "",
    });
    setError(null);
    setFormOpen(true);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const payload = {
        title: form.title.trim(),
        category: form.category,
        remindAt: form.remindAt ? new Date(form.remindAt).toISOString() : "",
        targetType: form.targetType || null,
        targetName: form.targetName.trim() || null,
        assigneeId: form.assigneeId || null,
        note: form.note.trim() || null,
      };
      const res = await fetch(form.id ? `/api/reminders/${form.id}` : "/api/reminders", {
        method: form.id ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setError(data.message || data.error || "保存失败，请稍后重试");
        return;
      }
      closeForm();
      await reloadAll();
    } catch {
      setError("网络异常，保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function toggleComplete(r: ReminderRow) {
    setError(null);
    setBusyId(r.id);
    try {
      const res = await fetch(`/api/reminders/${r.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ completed: !r.completedAt }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setError(data.message || data.error || "更新完成状态失败");
        return;
      }
      await reloadAll();
    } catch {
      setError("网络异常，更新完成状态失败");
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(r: ReminderRow) {
    if (typeof window !== "undefined" && !window.confirm(`确定删除提醒「${r.title}」吗？`)) return;
    setError(null);
    setBusyId(r.id);
    try {
      const res = await fetch(`/api/reminders/${r.id}`, {
        method: "DELETE",
        credentials: "same-origin",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setError(data.message || data.error || "删除提醒失败");
        return;
      }
      if (form.id === r.id) closeForm();
      await reloadAll();
    } catch {
      setError("网络异常，删除提醒失败");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Card>
      <CardHeader
        title="手动提醒"
        description="按品聘任务类别手动新建提醒：可指派给同事、关联候选人或客户，过期未完成会标红。"
        extra={
          <Button variant="primary" size="sm" icon={<Icon name="plus" size={14} />} onClick={openCreate}>
            新建提醒
          </Button>
        }
      />
      <CardBody>
        <div className="ai-stack ai-stack--tight">
          {error && (
            <Banner tone="danger" title="操作失败">
              {error}
            </Banner>
          )}

          <div className="ai-row ai-row--between">
            <div className="ai-row">
              {REMINDER_SCOPES.map((s) => (
                <Button
                  key={s.key}
                  size="sm"
                  variant={scope === s.key ? "primary" : "default"}
                  aria-pressed={scope === s.key}
                  onClick={() => setScope(s.key)}
                >
                  {s.label}（{counts[s.key]}）
                </Button>
              ))}
            </div>
            <span className="ai-muted">{scopeHint}</span>
          </div>

          {formOpen && (
            <form className="ai-stack ai-stack--tight" onSubmit={handleSubmit}>
              <div className="ai-strong">{form.id ? "编辑提醒" : "新建提醒"}</div>
              <div className="ai-grid ai-grid--2">
                <Input
                  label="标题"
                  required
                  maxLength={200}
                  value={form.title}
                  placeholder="例：给张伟打电话确认面试意向"
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                />
                <Select
                  label="类别"
                  options={CATEGORY_OPTIONS}
                  value={form.category}
                  onChange={(e) => setForm({ ...form, category: e.target.value })}
                />
                <Input
                  label="提醒时间"
                  type="datetime-local"
                  required
                  value={form.remindAt}
                  onChange={(e) => setForm({ ...form, remindAt: e.target.value })}
                />
                <Select
                  label="对象类型"
                  options={TARGET_TYPE_OPTIONS}
                  value={form.targetType}
                  onChange={(e) => setForm({ ...form, targetType: e.target.value })}
                />
                <Input
                  label="对象名称"
                  maxLength={200}
                  value={form.targetName}
                  placeholder="例：张伟 / XX 科技 / 后端负责人岗位"
                  onChange={(e) => setForm({ ...form, targetName: e.target.value })}
                />
                <Select
                  label="指派给"
                  options={assigneeOptions}
                  value={form.assigneeId}
                  onChange={(e) => setForm({ ...form, assigneeId: e.target.value })}
                />
              </div>
              <Field label="备注">
                <textarea
                  className="ds-field__control"
                  rows={2}
                  maxLength={2000}
                  value={form.note}
                  placeholder="补充说明（选填）"
                  onChange={(e) => setForm({ ...form, note: e.target.value })}
                />
              </Field>
              <div className="ai-row">
                <Button type="submit" variant="primary" size="sm" loading={saving}>
                  {form.id ? "保存修改" : "创建提醒"}
                </Button>
                <Button size="sm" onClick={closeForm}>
                  取消
                </Button>
              </div>
            </form>
          )}

          {visible.length === 0 ? (
            <EmptyState
              icon={<Icon name="inbox" size={24} />}
              title="暂无手动提醒"
              description="点击右上角「新建提醒」，按任务类别记录要跟进的事项。"
            />
          ) : (
            <DataTable minWidth={920} head={
              <>
                <th>标题</th>
                <th>类别</th>
                <th>对象</th>
                <th>提醒时间</th>
                <th>创建 / 指派</th>
                <th>状态</th>
                <th>操作</th>
              </>
            } footer={`共 ${visible.length} 条`}>
              {visible.map((r) => {
                const overdue = !r.completedAt && new Date(r.remindAt).getTime() < now;
                const categoryLabel = REMINDER_CATEGORY_LABEL[r.category] || r.category || "其他";
                const categoryTone = REMINDER_CATEGORY_TONE[r.category] || "neutral";
                const targetLabel = r.targetName
                  ? `${REMINDER_TARGET_TYPE_LABEL[r.targetType || ""] || ""} ${r.targetName}`.trim()
                  : r.targetType
                    ? REMINDER_TARGET_TYPE_LABEL[r.targetType] || r.targetType
                    : "";
                const canEdit = isAdmin || r.ownerId === currentUserId || r.assigneeId === currentUserId;
                const assigneeLabel = r.assigneeId
                  ? r.assigneeName || r.assigneeId
                  : "自己";
                const busy = busyId === r.id;
                return (
                  <tr key={r.id}>
                    <td data-label="标题" className="ai-cell-wrap">
                      <div className="ai-strong">{r.title}</div>
                      {r.note && <div className="ai-sub">{r.note}</div>}
                    </td>
                    <td data-label="类别">
                      <Tag tone={categoryTone} size="sm">
                        {categoryLabel}
                      </Tag>
                    </td>
                    <td data-label="对象" className="ai-cell-sub">
                      {targetLabel || <span className="ai-cell-muted">—</span>}
                    </td>
                    <td data-label="提醒时间" className="ai-cell-sub">
                      <span>{fmtDateTime(r.remindAt)}</span>
                      {overdue && (
                        <Tag tone="danger" size="sm">
                          已逾期
                        </Tag>
                      )}
                    </td>
                    <td data-label="创建 / 指派" className="ai-cell-sub">
                      {r.ownerName || r.ownerId}
                      {r.assigneeId && r.assigneeId !== r.ownerId ? ` → ${assigneeLabel}` : ""}
                    </td>
                    <td data-label="状态">
                      {r.completedAt ? (
                        <Tag tone="ok" size="sm">
                          已完成
                        </Tag>
                      ) : (
                        <Tag tone="neutral" size="sm">
                          未完成
                        </Tag>
                      )}
                    </td>
                    <td data-label="操作">
                      {canEdit ? (
                        <div className="ai-row">
                          <Button size="sm" loading={busy} onClick={() => toggleComplete(r)}>
                            {r.completedAt ? "取消完成" : "标记完成"}
                          </Button>
                          <Button size="sm" icon={<Icon name="edit" size={14} />} onClick={() => startEdit(r)}>
                            编辑
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            icon={<Icon name="trash" size={14} />}
                            onClick={() => handleDelete(r)}
                          >
                            删除
                          </Button>
                        </div>
                      ) : (
                        <span className="ai-cell-muted">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </DataTable>
          )}
        </div>
      </CardBody>
    </Card>
  );
}
