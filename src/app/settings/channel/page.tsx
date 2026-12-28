// AI Hunter · /settings/channel
// 通用设置 → 招聘渠道
// 表格: ID / Code / 中文 / 英文 / 状态
// 操作: + 新增, 启用/禁用 (内置只能改 status), 删除 (自定义可删)
// 视觉: 设计系统 v2 (PageHeader + DataTable + Toolbar + Banner)

"use client";

// v0.8.32 hotfix (D-35/D-36 铁律): settings 需要 admin/boss session 才能渲染,
// build 阶段没 session 触发 prerender 失败 (实战: /settings/company "Cannot read properties of undefined (reading 'run')")。
// force-dynamic 让 next 14 build 跳过 prerender, 只走运行时 render。
export const dynamic = 'force-dynamic';

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import {
  Banner,
  Button,
  Card,
  CardBody,
  CardHeader,
  DataTable,
  EmptyState,
  Input,
  PageHeader,
  Tag,
  Toolbar,
} from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import { ROLE_LABEL, labelOf } from "@/lib/labels";

interface Channel {
  id: string;
  workspaceId: string | null;
  code: string;
  nameZh: string;
  nameEn: string;
  status: "enabled" | "disabled";
  order: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

interface UserSession { id: string; role: string; name: string; }

export default function ChannelPage() {
  const router = useRouter();
  const [session, setSession] = useState<UserSession | null>(null);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [newForm, setNewForm] = useState({ code: "", nameZh: "", nameEn: "", order: 100 });
  const [search, setSearch] = useState("");

  const isReadOnly = session ? !["admin", "boss"].includes(session.role) : true;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await fetch("/api/settings/channel", { credentials: "same-origin" });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      setChannels(j.channels || []);
    } catch (e: any) {
      setError(e?.message || "加载失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetch("/api/auth/me", { credentials: "same-origin" })
      .then((r) => r.json())
      .then((s) => {
        if (!s?.id) {
          router.push("/login?from=" + encodeURIComponent("/settings/channel"));
          return;
        }
        setSession(s);
        return load();
      })
      .catch(() => {});
  }, [router, load]);

  // 改 status (内置可用)
  const toggleStatus = useCallback(async (ch: Channel) => {
    const newStatus = ch.status === "enabled" ? "disabled" : "enabled";
    try {
      const r = await fetch(`/api/settings/channel/${ch.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: newStatus }),
        credentials: "same-origin",
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.message || `HTTP ${r.status}`);
      await load();
    } catch (e: any) {
      alert("改 status 失败: " + (e?.message || "unknown"));
    }
  }, [load]);

  // 删 (自定义可用)
  const onDelete = useCallback(async (ch: Channel) => {
    if (!confirm(`确定删除渠道 "${ch.nameZh}" (${ch.code}) ?`)) return;
    try {
      const r = await fetch(`/api/settings/channel/${ch.id}`, { method: "DELETE", credentials: "same-origin" });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.message || `HTTP ${r.status}`);
      await load();
    } catch (e: any) {
      alert("删除失败: " + (e?.message || "unknown"));
    }
  }, [load]);

  // 新增
  const onAdd = useCallback(async () => {
    setError(null);
    try {
      const r = await fetch("/api/settings/channel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(newForm),
        credentials: "same-origin",
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.message || `HTTP ${r.status}`);
      setShowAdd(false);
      setNewForm({ code: "", nameZh: "", nameEn: "", order: 100 });
      await load();
    } catch (e: any) {
      setError("新增失败: " + (e?.message || "unknown"));
    }
  }, [newForm, load]);

  const filtered = channels.filter((c) => {
    if (!search) return true;
    const s = search.toLowerCase();
    return c.code.toLowerCase().includes(s) || c.nameZh.toLowerCase().includes(s) || c.nameEn.toLowerCase().includes(s);
  });

  return (
    <div>
      <PageHeader
        title="招聘渠道"
        description="内置渠道与自定义渠道"
        breadcrumb={
          <span className="st-crumb">
            <a href="/settings">设置</a>
            <span className="st-crumb__sep">/</span>
            <span className="st-crumb__current">招聘渠道</span>
          </span>
        }
      />

      {isReadOnly && (
        <Banner tone="warn" icon={<Icon name="alert" size={16} />} className="st-mb-4">
          当前角色「{labelOf(ROLE_LABEL, session?.role ?? "")}」只读, 仅管理员 / 老板可修改招聘渠道
        </Banner>
      )}

      <Toolbar
        left={
          <>
            <Input
              className="st-ch-search"
              placeholder="搜索渠道…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="搜索渠道"
            />
          </>
        }
        right={
          !isReadOnly && (
            <Button variant="default" size="sm" onClick={() => setShowAdd(!showAdd)}>
              {showAdd ? "取消" : "+ 新增渠道"}
            </Button>
          )
        }
      />

      {showAdd && !isReadOnly && (
        <Card className="st-mt-4">
          <CardHeader title="新增渠道" />
          <CardBody>
            <div className="st-grid-2">
              <Input
                label="Code (英文)"
                placeholder="code (英文)"
                value={newForm.code}
                onChange={(e) => setNewForm({ ...newForm, code: e.target.value })}
              />
              <Input
                label="中文名"
                placeholder="中文名"
                value={newForm.nameZh}
                onChange={(e) => setNewForm({ ...newForm, nameZh: e.target.value })}
              />
              <Input
                label="English name"
                placeholder="English name"
                value={newForm.nameEn}
                onChange={(e) => setNewForm({ ...newForm, nameEn: e.target.value })}
              />
              <Input
                label="排序"
                type="number"
                placeholder="order"
                value={newForm.order}
                onChange={(e) => setNewForm({ ...newForm, order: Number(e.target.value) })}
              />
            </div>
            <div className="st-savebar">
              <Button variant="primary" size="sm" onClick={onAdd}>
                保存
              </Button>
            </div>
          </CardBody>
        </Card>
      )}

      <Card className="st-mt-4" padded={false}>
        <CardBody>
          {filtered.length === 0 && !loading ? (
            <EmptyState
              title="暂无渠道"
              description={search ? "没有匹配当前搜索的渠道" : "点击「新增渠道」添加第一个渠道"}
            />
          ) : (
            <DataTable
              flush
              minWidth={880}
              head={
                <>
                  <th>ID</th>
                  <th>Code</th>
                  <th>中文</th>
                  <th>English</th>
                  <th>状态</th>
                  <th>来源</th>
                  {!isReadOnly && <th>操作</th>}
                </>
              }
              footer={
                `共 ${channels.length} 个渠道 (内置 ${channels.filter((c) => c.workspaceId === null).length} + 自定义 ${channels.filter((c) => c.workspaceId !== null).length})` +
                (filtered.length !== channels.length ? ` · 过滤后 ${filtered.length}` : "")
              }
            >
              {filtered.map((c) => (
                <tr key={c.id}>
                  <td data-label="ID">
                    <span className="st-mono st-sub">{c.id.slice(-8)}</span>
                  </td>
                  <td data-label="Code">
                    <code className="st-mono">{c.code}</code>
                  </td>
                  <td data-label="中文">{c.nameZh}</td>
                  <td data-label="English">{c.nameEn}</td>
                  <td data-label="状态">
                    <Tag tone={c.status === "enabled" ? "ok" : "neutral"} size="sm">
                      {c.status === "enabled" ? "启用" : "禁用"}
                    </Tag>
                  </td>
                  <td data-label="来源">
                    <span className="st-sub">
                      {c.workspaceId === null ? "内置" : "自定义"}
                    </span>
                  </td>
                  {!isReadOnly && (
                    <td data-label="操作">
                      <div className="st-quick-row">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => toggleStatus(c)}
                          title={c.status === "enabled" ? "禁用" : "启用"}
                        >
                          {c.status === "enabled" ? "禁用" : "启用"}
                        </Button>
                        {c.workspaceId !== null && (
                          <Button variant="ghost" size="sm" onClick={() => onDelete(c)}>
                            删除
                          </Button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </DataTable>
          )}
        </CardBody>
      </Card>

      {error && (
        <Banner tone="danger" icon={<Icon name="x-circle" size={16} />} className="st-mt-4">
          {error}
        </Banner>
      )}
    </div>
  );
}
