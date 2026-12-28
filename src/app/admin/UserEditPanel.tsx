"use client";

// AI Hunter · Admin 用户编辑面板
// 服务端组件 page.tsx 拉用户列表, 透传本客户端组件渲染表格 + 编辑 modal
// 操作: 点编辑按钮 → 弹 modal → 改 name/title/email/role/avatar → PATCH /api/admin/users/[id]
// 视觉: 设计系统 v2 (ds-* 组件) + pages/admin.css
// 角色不再靠色相区分 —— 统一用中性墨色 + 文字标签。

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, CardBody, CardHeader, DataTable, Field, Input, Select, Tag } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import type { User, Role } from "@/lib/data-types";

interface UserEditPanelProps {
  users: User[];
  counts: { advisor: number; leader: number; boss: number; admin: number };
}

const ROLE_OPTIONS: { value: Role; label: string }[] = [
  { value: "advisor", label: "顾问" },
  { value: "leader", label: "Leader" },
  { value: "boss", label: "老板" },
  { value: "admin", label: "管理员" },
];

const ROLE_LABEL: Record<Role, string> = {
  advisor: "顾问",
  leader: "Leader",
  boss: "老板",
  admin: "管理员",
  finance: "财务",
};

// 头像底色: 中性墨色系, 不再用色相编码角色 (角色靠文字标签区分)
const AVATAR_COLORS = [
  "var(--ds-text-1)",
  "var(--ds-text-2)",
  "var(--ds-text-3)",
  "var(--ds-accent)",
  "var(--ds-ok-ink)",
  "var(--ds-warn-ink)",
  "var(--ds-info-ink)",
  "var(--ds-danger-ink)",
];

export function UserEditPanel({ users: initialUsers, counts }: UserEditPanelProps) {
  const router = useRouter();
  const [users, setUsers] = useState<User[]>(initialUsers);
  const [editing, setEditing] = useState<User | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filterRole, setFilterRole] = useState<Role | "all">("all");
  const [_, startTransition] = useTransition();

  // 加用户 + 重置密码 modal 状态
  const [adding, setAdding] = useState(false);
  const [resetting, setResetting] = useState<User | null>(null);
  const [resetResult, setResetResult] = useState<{ newPassword: string; userId: string } | null>(null);

  // 过滤
  const filtered = filterRole === "all" ? users : users.filter((u) => u.role === filterRole);

  const handleSave = async (updated: User) => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/users/${updated.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: updated.name,
          title: updated.title,
          email: updated.email,
          role: updated.role,
          avatar: updated.avatar,
          // 2026-12-15: 飞书 openId + 直属上级 (空字符串 = 解除)
          openId: (updated.openId ?? "").trim(),
          managerId: updated.managerId ?? "",
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.message || data.error || `保存失败 (${res.status})`);
        return;
      }
      // 更新本地 state
      setUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
      setEditing(null);
      // 触发 server component 重新拉数据
      startTransition(() => router.refresh());
    } catch (e: any) {
      setError(e?.message || "网络错误");
    } finally {
      setSaving(false);
    }
  };

  // 加用户后端调用
  const handleAdd = async (input: { phone: string; initialPassword: string; name: string; role: Role; title: string; avatar: string; openId: string; managerId: string }) => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...input,
          openId: input.openId.trim() || undefined,
          managerId: input.managerId || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.message || data.error || `添加失败 (${res.status})`);
        return;
      }
      // 关闭 modal + 提示新用户 + 触发刷新
      setAdding(false);
      // 一次性展示新建的账号信息 (含明文密码给 admin 抄给用户)
      setResetResult({ newPassword: data.user.initialPassword, userId: data.user.id });
      startTransition(() => router.refresh());
    } catch (e: any) {
      setError(e?.message || "网络错误");
    } finally {
      setSaving(false);
    }
  };

  // 重置密码后端调用
  const handleResetPassword = async (userToReset: User, customPwd?: string) => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/users/${userToReset.id}/reset-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: customPwd ? JSON.stringify({ newPassword: customPwd }) : "{}",
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.message || data.error || `重置失败 (${res.status})`);
        return;
      }
      // 展示新密码给 admin 抄给用户 (一次性, 关掉 modal 后消失)
      setResetResult({ newPassword: data.newPassword, userId: data.userId });
      setResetting(null);
      startTransition(() => router.refresh());
    } catch (e: any) {
      setError(e?.message || "网络错误");
    } finally {
      setSaving(false);
    }
  };

  // 软删除 (离职) 二次确认
  const handleDelete = async (userToDelete: User) => {
    const confirmed = window.confirm(
      `确定让 ${userToDelete.name} (${userToDelete.id}) 进入离职状态吗?\n\n` +
        `离职后:\n` +
        `1. ${userToDelete.id} 身份无法再登录 (cookie/header 自动 fallback u-1)\n` +
        `2. 候选人历史 ownerId 仍保留 (${userToDelete.id} 跟进的候选人不会丢)\n` +
        `3. admin 列表里状态变为「已离职」\n\n` +
        `继续吗?`
    );
    if (!confirmed) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/users/${userToDelete.id}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok) {
        setError(data.message || data.error || `离职失败 (${res.status})`);
        return;
      }
      // 更新本地 state: 标记为 offboarded
      setUsers((prev) =>
        prev.map((u) => (u.id === userToDelete.id ? { ...u, status: "offboarded", offboardedAt: data.user.offboardedAt } : u))
      );
      setEditing(null);
      startTransition(() => router.refresh());
    } catch (e: any) {
      setError(e?.message || "网络错误");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card padded={false}>
      <CardHeader
        title={`用户列表 · ${users.length} 人`}
        extra={
          <>
            <div className="adm-row">
              <FilterTag active={filterRole === "all"} onClick={() => setFilterRole("all")}>
                全部 {users.length}
              </FilterTag>
              <FilterTag active={filterRole === "advisor"} onClick={() => setFilterRole("advisor")}>
                顾问 {counts.advisor}
              </FilterTag>
              <FilterTag active={filterRole === "leader"} onClick={() => setFilterRole("leader")}>
                Leader {counts.leader}
              </FilterTag>
              <FilterTag active={filterRole === "boss"} onClick={() => setFilterRole("boss")}>
                老板 {counts.boss}
              </FilterTag>
              <FilterTag active={filterRole === "admin"} onClick={() => setFilterRole("admin")}>
                Admin {counts.admin}
              </FilterTag>
            </div>
            <Button
              variant="primary"
              size="sm"
              icon={<Icon name="plus" size={16} />}
              onClick={() => { setAdding(true); setError(null); setResetResult(null); }}
            >
              加用户
            </Button>
          </>
        }
      />
      <CardBody>
        {error && (
          <div className="adm-banner-error adm-mb-3" role="alert">
            {error}
          </div>
        )}
        <DataTable
          flush
          minWidth={880}
          head={
            <>
              <th>用户</th>
              <th>角色</th>
              <th>权限组 (title)</th>
              <th>状态</th>
              <th>操作</th>
            </>
          }
          footer={`共 ${filtered.length} 人`}
        >
          {filtered.map((u) => (
            <tr key={u.id}>
              <td data-label="用户">
                <div className="adm-row adm-row--gap-10">
                  <span className="adm-avatar" style={{ background: u.avatar }}>
                    {u.initials}
                  </span>
                  <span className="adm-cell-stack">
                    <span className="adm-cell-name">{u.name}</span>
                    <span className="adm-sub">{u.email}</span>
                    {/* 2026-12-15: 用户管理页新增两个字段的概览 */}
                    <span className="adm-sub">
                      上级：{users.find((x) => x.id === u.managerId)?.name || "未设置"} · 飞书：{u.openId ? "已绑定" : "未绑定"}
                    </span>
                  </span>
                </div>
              </td>
              <td data-label="角色">
                <Tag tone="neutral" size="sm">
                  {ROLE_LABEL[u.role]}
                </Tag>
              </td>
              <td data-label="权限组 (title)">{u.title}</td>
              <td data-label="状态">
                {u.status === "offboarded" ? (
                  <Tag tone="danger" size="sm">
                    已离职
                  </Tag>
                ) : (
                  <Tag tone="ok" size="sm">
                    活跃
                  </Tag>
                )}
              </td>
              <td data-label="操作">
                <div className="adm-cell-actions">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => { setEditing(u); setError(null); }}
                    disabled={u.status === "offboarded"}
                  >
                    {u.status === "offboarded" ? "已离职" : "编辑"}
                  </Button>
                  {/* 重置密码按钮 (离职用户也允许重置, 方便重新激活) */}
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => { setResetting(u); setError(null); setResetResult(null); }}
                    title={`重置 ${u.name} 的密码 (生成 8 位随机或自定义)`}
                  >
                    重置密码
                  </Button>
                </div>
              </td>
            </tr>
          ))}
        </DataTable>
      </CardBody>

      {/* 编辑 modal */}
      {editing && (
        <EditUserModal
          user={editing}
          users={users}
          saving={saving}
          error={error}
          onCancel={() => { setEditing(null); setError(null); }}
          onSave={handleSave}
          onDelete={handleDelete}
        />
      )}

      {/* 加用户 modal */}
      {adding && (
        <AddUserModal
          users={users}
          saving={saving}
          error={error}
          onCancel={() => { setAdding(false); setError(null); }}
          onAdd={handleAdd}
        />
      )}

      {/* 重置密码 modal */}
      {resetting && (
        <ResetPasswordModal
          user={resetting}
          saving={saving}
          error={error}
          onCancel={() => { setResetting(null); setError(null); }}
          onReset={handleResetPassword}
        />
      )}

      {/* 重置/新建密码结果展示 (一次性, 关掉后消失) */}
      {resetResult && (
        <ShowPasswordModal
          userId={resetResult.userId}
          newPassword={resetResult.newPassword}
          onClose={() => setResetResult(null)}
        />
      )}
    </Card>
  );
}

// ============== Filter Tag ==============
function FilterTag({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={active ? "adm-filter-tag adm-filter-tag--active" : "adm-filter-tag"}
    >
      {children}
    </button>
  );
}

// ============== Edit Modal ==============
function EditUserModal({
  user, users, saving, error, onCancel, onSave, onDelete,
}: {
  user: User; users: User[]; saving: boolean; error: string | null;
  onCancel: () => void; onSave: (u: User) => void;
  onDelete: (u: User) => void;
}) {
  const [form, setForm] = useState<User>(user);

  const update = <K extends keyof User>(k: K, v: User[K]) => {
    setForm((prev) => ({ ...prev, [k]: v }));
  };

  const isAdmin = user.role === "admin";
  const isOffboarded = user.status === "offboarded";

  return (
    <div className="adm-modal-mask" onClick={onCancel}>
      <div className="adm-modal" onClick={(e) => e.stopPropagation()}>
        <div className="adm-modal__hd">
          <h3>
            编辑用户 · {user.id}
            {isOffboarded && (
              <Tag tone="danger" size="sm" className="adm-ml-2">
                已离职
              </Tag>
            )}
          </h3>
          <Button variant="ghost" size="sm" onClick={onCancel}>
            关闭
          </Button>
        </div>
        <div className="adm-modal__bd">
          {error && (
            <div className="adm-banner-error" role="alert">
              {error}
            </div>
          )}

          <Field label="姓名">
            <Input value={form.name} onChange={(e) => update("name", e.target.value)} disabled={isOffboarded} />
          </Field>

          <Field label="角色">
            <Select
              value={form.role}
              onChange={(e) => update("role", e.target.value as Role)}
              disabled={isOffboarded}
              options={ROLE_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
            />
          </Field>

          <Field label="权限组 (title)">
            <Input value={form.title} onChange={(e) => update("title", e.target.value)} disabled={isOffboarded} />
          </Field>

          <Field label="直属上级">
            <Select
              value={form.managerId ?? ""}
              onChange={(e) => update("managerId", e.target.value || null)}
              disabled={isOffboarded}
              options={[
                { value: "", label: "（不设直属上级）" },
                ...users
                  .filter((x) => x.id !== user.id && x.status !== "offboarded")
                  .map((x) => ({ value: x.id, label: `${x.name}（${x.id}）` })),
              ]}
            />
            <div className="adm-hint adm-mt-2">
              项目职位审核的审核人：普通顾问新建项目由直属上级审核；不设则自动免审
            </div>
          </Field>

          <Field label="飞书 openId">
            <Input
              value={form.openId ?? ""}
              onChange={(e) => update("openId", e.target.value)}
              placeholder="ou_xxx（留空表示不绑定）"
              disabled={isOffboarded}
            />
            <div className="adm-hint adm-mt-2">
              绑定后才会收到待审核 / 审核结果等飞书通知；open_id 可在飞书后台用户详情查看
            </div>
          </Field>

          <Field label="邮箱">
            <Input type="email" value={form.email} onChange={(e) => update("email", e.target.value)} disabled={isOffboarded} />
          </Field>

          <Field label="头像颜色">
            <div className="adm-swatches">
              {AVATAR_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => update("avatar", c)}
                  disabled={isOffboarded}
                  className={form.avatar === c ? "adm-swatch adm-swatch--active" : "adm-swatch"}
                  style={{ background: c }}
                  title={c}
                  aria-label={`头像颜色 ${c}`}
                />
              ))}
            </div>
            <div className="adm-hint adm-mt-2">当前: {form.avatar}</div>
          </Field>

          <Field label="头像缩写">
            <Input
              value={form.initials}
              maxLength={2}
              onChange={(e) => update("initials", e.target.value)}
              className="adm-input-w60"
              disabled={isOffboarded}
            />
          </Field>

          {isOffboarded && (
            <div className="adm-banner-warn">
              <span className="adm-banner-icon">
                <Icon name="alert" size={16} />
              </span>
              <span>
                该用户已离职 (offboardedAt: {user.offboardedAt || "(时间未知)"}), 不能编辑。后续不能用 {user.id} 身份进系统, 但候选人历史 ownerId 仍保留。
              </span>
            </div>
          )}

          <div className="adm-row adm-row--between adm-mt-3">
            {/* 左侧: 删除按钮 */}
            <div>
              {!isAdmin && !isOffboarded && (
                <Button
                  variant="default"
                  size="sm"
                  onClick={() => onDelete(user)}
                  disabled={saving}
                  className="adm-btn-danger-soft"
                  title="软删除: 进入离职状态, 不能用自己身份进系统"
                >
                  离职
                </Button>
              )}
              {isAdmin && (
                <span className="adm-hint">admin 角色受保护, 不能删除</span>
              )}
            </div>
            {/* 右侧: 取消 + 保存 */}
            <div className="adm-row">
              <Button variant="default" onClick={onCancel} disabled={saving}>
                取消
              </Button>
              <Button
                variant="primary"
                onClick={() => onSave(form)}
                disabled={saving || isOffboarded}
                loading={saving}
              >
                保存
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ============== 加用户 Modal ==============
function AddUserModal({
  users, saving, error, onCancel, onAdd,
}: {
  users: User[]; saving: boolean; error: string | null;
  onCancel: () => void;
  onAdd: (input: { phone: string; initialPassword: string; name: string; role: Role; title: string; avatar: string; openId: string; managerId: string }) => void;
}) {
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<Role>("advisor");
  const [title, setTitle] = useState("");
  const [avatar, setAvatar] = useState(AVATAR_COLORS[0]);
  const [openId, setOpenId] = useState("");
  const [managerId, setManagerId] = useState("");
  const [showPwd, setShowPwd] = useState(false);

  // 自动生成 8 位随机密码 (大小写字母+数字, 排除易混字符 0/O/1/l/I)
  const genPassword = () => {
    const chars = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789";
    const bytes = new Uint8Array(8);
    // 用 Web Crypto API (浏览器原生, 不用 require)
    globalThis.crypto.getRandomValues(bytes);
    let p = "";
    for (let i = 0; i < 8; i++) p += chars[bytes[i] % chars.length];
    setPassword(p);
    setShowPwd(true);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onAdd({ phone: phone.trim(), initialPassword: password, name: name.trim(), role, title: title.trim(), avatar, openId, managerId });
  };

  return (
    <div className="adm-modal-mask" onClick={onCancel}>
      <form className="adm-modal" onClick={(e) => e.stopPropagation()} onSubmit={handleSubmit}>
        <div className="adm-modal__hd">
          <h3>加用户</h3>
          <Button variant="ghost" size="sm" onClick={onCancel}>
            关闭
          </Button>
        </div>
        <div className="adm-modal__bd">
          {error && (
            <div className="adm-banner-error" role="alert">
              {error}
            </div>
          )}

          <Field label="手机号 (11 位, 登录账号)">
            <Input
              type="tel"
              inputMode="numeric"
              maxLength={11}
              required
              value={phone}
              onChange={(e) => setPhone(e.target.value.replace(/\D/g, ""))}
              placeholder="请输入手机号"
            />
          </Field>

          <Field label="姓名">
            <Input required value={name} onChange={(e) => setName(e.target.value)} placeholder="请输入姓名" />
          </Field>

          <Field label="角色">
            <Select
              value={role}
              onChange={(e) => setRole(e.target.value as Role)}
              options={ROLE_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
            />
          </Field>

          <Field label="权限组 (title)">
            <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="高级顾问 · KA 组" />
          </Field>

          <Field label="直属上级 (选填)">
            <Select
              value={managerId}
              onChange={(e) => setManagerId(e.target.value)}
              options={[
                { value: "", label: "（暂不设置）" },
                ...users
                  .filter((x) => x.status !== "offboarded")
                  .map((x) => ({ value: x.id, label: `${x.name}（${x.id}）` })),
              ]}
            />
            <div className="adm-hint adm-mt-2">普通顾问新建项目职位由直属上级审核；不设则自动免审</div>
          </Field>

          <Field label="飞书 openId (选填)">
            <Input
              value={openId}
              onChange={(e) => setOpenId(e.target.value)}
              placeholder="ou_xxx（留空表示暂不绑定）"
            />
            <div className="adm-hint adm-mt-2">绑定后才会收到待审核 / 审核结果等飞书通知；可稍后在「编辑」里补填</div>
          </Field>

          <Field label="头像颜色">
            <div className="adm-swatches">
              {AVATAR_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setAvatar(c)}
                  className={avatar === c ? "adm-swatch adm-swatch--active" : "adm-swatch"}
                  style={{ background: c }}
                  title={c}
                  aria-label={`头像颜色 ${c}`}
                />
              ))}
            </div>
          </Field>

          <Field label="初始密码 (用户首次登录会强制改密)">
            <div className="adm-row">
              <Input
                className="adm-grow"
                type={showPwd ? "text" : "password"}
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="至少 6 位"
              />
              <Button variant="default" size="sm" onClick={() => setShowPwd((v) => !v)}>
                {showPwd ? "隐藏" : "显示"}
              </Button>
              <Button variant="default" size="sm" onClick={genPassword} title="生成 8 位随机密码">
                随机
              </Button>
            </div>
            <div className="adm-hint adm-mt-2">用户首次登录会看到 /change-password 提示, 必须改密才能进系统</div>
          </Field>

          <div className="adm-row adm-row--end adm-mt-3">
            <Button variant="default" onClick={onCancel} disabled={saving}>
              取消
            </Button>
            <Button type="submit" variant="primary" disabled={saving} loading={saving}>
              创建用户
            </Button>
          </div>
        </div>
      </form>
    </div>
  );
}

// ============== 重置密码 Modal ==============
function ResetPasswordModal({
  user, saving, error, onCancel, onReset,
}: {
  user: User; saving: boolean; error: string | null;
  onCancel: () => void; onReset: (user: User, customPwd?: string) => void;
}) {
  const [customPwd, setCustomPwd] = useState("");
  const [showPwd, setShowPwd] = useState(false);

  return (
    <div className="adm-modal-mask" onClick={onCancel}>
      <div className="adm-modal" onClick={(e) => e.stopPropagation()}>
        <div className="adm-modal__hd">
          <h3>重置密码 · {user.name}</h3>
          <Button variant="ghost" size="sm" onClick={onCancel}>
            关闭
          </Button>
        </div>
        <div className="adm-modal__bd">
          {error && (
            <div className="adm-banner-error" role="alert">
              {error}
            </div>
          )}

          <div className="adm-banner-warn adm-banner-warn--block">
            <span className="adm-banner-icon">
              <Icon name="alert" size={16} />
            </span>
            <span>
              <b>重置后:</b>
              <ul className="adm-plain-list">
                <li>{user.name} 旧密码立即失效</li>
                <li>新密码 <b>只展示一次</b> (关掉这个弹窗后不再显示), 请抄给用户</li>
                <li>用户首次登录会被提示改密 (mustChangePassword=true)</li>
              </ul>
            </span>
          </div>

          <Field label="自定义新密码 (留空则生成 8 位随机)">
            <div className="adm-row">
              <Input
                className="adm-grow"
                type={showPwd ? "text" : "password"}
                minLength={6}
                value={customPwd}
                onChange={(e) => setCustomPwd(e.target.value)}
                placeholder="留空生成随机"
              />
              <Button variant="default" size="sm" onClick={() => setShowPwd((v) => !v)}>
                {showPwd ? "隐藏" : "显示"}
              </Button>
            </div>
          </Field>

          <div className="adm-row adm-row--end adm-mt-3">
            <Button variant="default" onClick={onCancel} disabled={saving}>
              取消
            </Button>
            <Button
              variant="primary"
              onClick={() => onReset(user, customPwd || undefined)}
              disabled={saving}
              loading={saving}
            >
              确认重置
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ============== 展示一次性新密码 ==============
function ShowPasswordModal({
  userId, newPassword, onClose,
}: {
  userId: string; newPassword: string; onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    try {
      navigator.clipboard.writeText(newPassword);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (e) { console.warn(e); }
  };
  return (
    <div className="adm-modal-mask" onClick={onClose}>
      <div className="adm-modal" onClick={(e) => e.stopPropagation()}>
        <div className="adm-modal__hd">
          <h3 className="adm-text-ok">密码已生成</h3>
          <Button variant="ghost" size="sm" onClick={onClose}>
            关闭
          </Button>
        </div>
        <div className="adm-modal__bd">
          <div className="adm-banner-ok adm-banner-ok--block">
            <span className="adm-banner-icon">
              <Icon name="check-circle" size={16} />
            </span>
            <span>
              <b>账号:</b> {userId}
              <br />
              <b>新密码 (一次性, 关掉后不再展示):</b>
              <div className="adm-row adm-mt-2">
                <code className="adm-secret">{newPassword}</code>
                <Button variant="primary" size="sm" onClick={copy}>
                  {copied ? "已复制" : "复制"}
                </Button>
              </div>
            </span>
          </div>
          <div className="adm-banner-accent adm-banner-accent--block">
            <span className="adm-banner-icon">
              <Icon name="bulb" size={16} />
            </span>
            <span>
              <b>使用流程:</b>
              <ol className="adm-plain-list">
                <li>把上面账号 + 密码告诉用户 (微信/钉钉/口头)</li>
                <li>用户首次登录会被提示改密, 必须改才能进系统</li>
                <li>关掉这个弹窗后, 新密码 <b>不再展示</b> (如果忘了, 再次重置即可)</li>
              </ol>
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
