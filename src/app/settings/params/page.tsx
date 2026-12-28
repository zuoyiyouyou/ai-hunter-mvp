// AI Hunter · /settings/params
// 通用设置 → 系统参数
// 4 个字典: 行业 / 职能 / 职级 / 城市
// 树状展开/折叠 + 拖拽手柄 + 同 parent 拖拽排序 + 拖到节点中部 = 改 parent
// 视觉: 设计系统 v2 (PageHeader + Card + Field + Banner)

"use client";

// v0.8.32 hotfix (D-35/D-36 铁律): settings 需要 admin/boss session 才能渲染,
// build 阶段没 session 触发 prerender 失败 (实战: /settings/company "Cannot read properties of undefined (reading 'run')")。
// force-dynamic 让 next 14 build 跳过 prerender, 只走运行时 render。
export const dynamic = 'force-dynamic';

import React, { useEffect, useState, useCallback, useMemo } from "react";
import { useRouter } from "next/navigation";
import { Banner, Button, Card, CardBody, CardHeader, Input, PageHeader, Tag } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import { ROLE_LABEL, labelOf } from "@/lib/labels";

interface DictItem {
  id: string;
  category: string;
  parentId: string | null;
  code: string;
  nameZh: string;
  nameEn: string | null;
  order: number;
  isLeaf: boolean;
  status: "enabled" | "disabled";
  createdAt: string;
  updatedAt: string;
}

interface UserSession { id: string; role: string; name: string; }

type DropPos = "before" | "after" | "inside";

const TABS = [
  { key: "industry", label: "行业", hint: "21 个一级" },
  { key: "function", label: "职能", hint: "8 个一级 (技术/产品/设计/运营/市场/销售/HR/财务)" },
  { key: "level",    label: "职级", hint: "7 个 P3-P9 (AI Hunter 通用)" },
  { key: "city",     label: "城市", hint: "12 个一二线" },
] as const;

export default function ParamsPage() {
  const router = useRouter();
  const [session, setSession] = useState<UserSession | null>(null);
  const [tab, setTab] = useState<typeof TABS[number]["key"]>("industry");
  const [items, setItems] = useState<DictItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [newForm, setNewForm] = useState({ code: "", nameZh: "", nameEn: "" });
  // 拖拽状态
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; pos: DropPos } | null>(null);
  // 展开的父节点 id 集合
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [reordering, setReordering] = useState(false);

  const isReadOnly = session ? !["admin", "boss"].includes(session.role) : true;

  const load = useCallback(async (cat: string) => {
    setLoading(true);
    setError(null);
    try {
      const r = await fetch(`/api/settings/params?category=${cat}`, { credentials: "same-origin" });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      setItems(j.items || []);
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
          router.push("/login?from=" + encodeURIComponent("/settings/params"));
          return;
        }
        setSession(s);
      })
      .catch(() => {});
  }, [router]);

  useEffect(() => {
    if (session) load(tab);
  }, [tab, session, load]);

  // 树状结构: 给定 items 构造 parentId → children 映射 + 顶层列表
  const tree = useMemo(() => {
    const byParent = new Map<string | null, DictItem[]>();
    for (const it of items) {
      const k = it.parentId || null;
      if (!byParent.has(k)) byParent.set(k, []);
      byParent.get(k)!.push(it);
    }
    for (const arr of byParent.values()) {
      arr.sort((a, b) => a.order - b.order);
    }
    return byParent;
  }, [items]);

  // 启禁用
  const toggleStatus = useCallback(async (it: DictItem) => {
    const newStatus = it.status === "enabled" ? "disabled" : "enabled";
    try {
      const r = await fetch(`/api/settings/params/${it.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: newStatus }),
        credentials: "same-origin",
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.message || `HTTP ${r.status}`);
      await load(tab);
    } catch (e: any) {
      alert("改 status 失败: " + (e?.message || "unknown"));
    }
  }, [tab, load]);

  // 删
  const onDelete = useCallback(async (it: DictItem) => {
    if (!confirm(`确定删除 "${it.nameZh}" (${it.code}) ?`)) return;
    try {
      const r = await fetch(`/api/settings/params/${it.id}`, { method: "DELETE", credentials: "same-origin" });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.message || `HTTP ${r.status}`);
      await load(tab);
    } catch (e: any) {
      alert("删除失败: " + (e?.message || "unknown"));
    }
  }, [tab, load]);

  // 新增
  const onAdd = useCallback(async () => {
    setError(null);
    try {
      const r = await fetch("/api/settings/params", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category: tab, ...newForm, isLeaf: true }),
        credentials: "same-origin",
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.message || `HTTP ${r.status}`);
      setShowAdd(false);
      setNewForm({ code: "", nameZh: "", nameEn: "" });
      await load(tab);
    } catch (e: any) {
      setError("新增失败: " + (e?.message || "unknown"));
    }
  }, [tab, newForm, load]);

  // 折叠/展开
  const toggleExpand = useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // 拖拽: 计算 drop position
  // 拖到节点上 1/3 = before, 中 1/3 = inside (改 parent), 下 1/3 = after
  const computeDropPos = useCallback((e: React.DragEvent, rowEl: HTMLElement): DropPos => {
    const rect = rowEl.getBoundingClientRect();
    const y = e.clientY - rect.top;
    const ratio = y / rect.height;
    if (ratio < 0.33) return "before";
    if (ratio > 0.66) return "after";
    return "inside";
  }, []);

  // 拖拽开始
  const onDragStart = useCallback((e: React.DragEvent, id: string) => {
    setDraggingId(id);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", id);
  }, []);

  // 拖拽经过某行
  const onDragOver = useCallback((e: React.DragEvent, rowEl: HTMLElement, targetId: string) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (draggingId === targetId) {
      setDropTarget(null);
      return;
    }
    const pos = computeDropPos(e, rowEl);
    setDropTarget({ id: targetId, pos });
  }, [draggingId, computeDropPos]);

  // 拖拽离开
  const onDragLeave = useCallback(() => {
    setDropTarget(null);
  }, []);

  // 拖拽结束
  const onDragEnd = useCallback(() => {
    setDraggingId(null);
    setDropTarget(null);
  }, []);

  // 释放: 计算新位置 + 调 reorder API
  const onDrop = useCallback(async (e: React.DragEvent, targetRowEl: HTMLElement, targetId: string) => {
    e.preventDefault();
    const sourceId = e.dataTransfer.getData("text/plain");
    if (!sourceId || sourceId === targetId) {
      setDraggingId(null);
      setDropTarget(null);
      return;
    }

    const source = items.find((i) => i.id === sourceId);
    const target = items.find((i) => i.id === targetId);
    if (!source || !target) return;

    const pos = computeDropPos(e, targetRowEl);
    let newParentId: string | null;
    let newOrder: number;

    if (pos === "inside") {
      // 拖到节点中部 = 改 parent (target 成为 source 的父)
      newParentId = target.id;
      // 排在 target 的 children 末尾
      const siblings = tree.get(target.id) || [];
      newOrder = siblings.length > 0 ? Math.max(...siblings.map((s) => s.order)) + 10 : 10;
    } else {
      // before/after: 跟 target 同 parent, 插到 target 之前/之后
      newParentId = target.parentId || null;
      const peers = (tree.get(newParentId) || []).filter((p) => p.id !== sourceId);
      const targetIdx = peers.findIndex((p) => p.id === target.id);
      if (pos === "before") {
        const before = targetIdx > 0 ? peers[targetIdx - 1] : null;
        newOrder = before ? Math.floor((before.order + target.order) / 2) : target.order - 10;
      } else {
        const after = targetIdx + 1 < peers.length ? peers[targetIdx + 1] : null;
        newOrder = after ? Math.floor((target.order + after.order) / 2) : target.order + 10;
      }
    }

    setReordering(true);
    setError(null);
    try {
      const r = await fetch("/api/settings/params/reorder", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          category: tab,
          updates: [{ id: sourceId, parentId: newParentId, order: newOrder }],
        }),
        credentials: "same-origin",
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.message || `HTTP ${r.status}`);
      // 拖入 inside 时自动展开目标父节点
      if (pos === "inside" && newParentId) {
        setExpanded((prev) => new Set(prev).add(newParentId as string));
      }
      await load(tab);
    } catch (e: any) {
      setError("拖拽排序失败: " + (e?.message || "unknown"));
    } finally {
      setReordering(false);
      setDraggingId(null);
      setDropTarget(null);
    }
  }, [items, tab, tree, computeDropPos, load]);

  // 渲染一行 (递归)
  const renderRow = (it: DictItem, depth: number): React.ReactNode => {
    const children = tree.get(it.id) || [];
    const hasChildren = children.length > 0;
    const isExpanded = expanded.has(it.id);
    const isDragging = draggingId === it.id;
    const isDropTarget = dropTarget?.id === it.id;
    const dropPos = isDropTarget ? dropTarget.pos : null;

    return (
      <React.Fragment key={it.id}>
        <div
          className={[
            "st-tree__row",
            isDragging ? "is-dragging" : "",
            dropPos === "before" ? "drop-before" : "",
            dropPos === "after" ? "drop-after" : "",
            dropPos === "inside" ? "drop-inside" : "",
          ].filter(Boolean).join(" ")}
          style={{ "--st-depth": depth } as React.CSSProperties}
          draggable={!isReadOnly}
          onDragStart={(e) => onDragStart(e, it.id)}
          onDragOver={(e) => {
            const row = e.currentTarget;
            onDragOver(e, row, it.id);
          }}
          onDragLeave={onDragLeave}
          onDragEnd={onDragEnd}
          onDrop={(e) => {
            const row = e.currentTarget;
            onDrop(e, row, it.id);
          }}
        >
          {/* 折叠/展开 */}
          <button
            type="button"
            className="st-tree__toggle"
            onClick={() => hasChildren && toggleExpand(it.id)}
            disabled={!hasChildren}
            aria-label={hasChildren ? (isExpanded ? "收起" : "展开") : undefined}
          >
            {hasChildren && (
              <Icon name={isExpanded ? "chevron-down" : "chevron-right"} size={14} />
            )}
          </button>
          {/* 拖拽手柄 */}
          {!isReadOnly && (
            <span className="st-tree__handle" title="拖拽排序">
              <Icon name="more" size={14} />
            </span>
          )}
          {isReadOnly && <span />}
          {/* Code */}
          <code className="st-tree__code">{it.code}</code>
          {/* 中文 */}
          <span style={{ fontWeight: depth === 0 ? 500 : 400 }}>{it.nameZh}</span>
          {/* English */}
          <span className="st-tree__en">{it.nameEn || "—"}</span>
          {/* 状态 */}
          {it.status === "enabled" ? (
            <Tag tone="ok" size="sm">启用</Tag>
          ) : (
            <Tag tone="neutral" size="sm">禁用</Tag>
          )}
          {/* 操作 */}
          <div className="st-tree__actions">
            {!isReadOnly && (
              <>
                <Button variant="ghost" size="sm" onClick={() => toggleStatus(it)}>
                  {it.status === "enabled" ? "禁用" : "启用"}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => onDelete(it)}>
                  删除
                </Button>
              </>
            )}
          </div>
        </div>
        {/* 递归子节点 */}
        {hasChildren && isExpanded && (
          <div>{children.map((c) => renderRow(c, depth + 1))}</div>
        )}
      </React.Fragment>
    );
  };

  // 顶层节点
  const topLevel = tree.get(null) || [];
  const activeTab = TABS.find((t) => t.key === tab);

  return (
    <div>
      <PageHeader
        title="系统参数"
        description="行业 / 职能 / 职级 / 城市"
        breadcrumb={
          <span className="st-crumb">
            <a href="/settings">设置</a>
            <span className="st-crumb__sep">/</span>
            <span className="st-crumb__current">系统参数</span>
          </span>
        }
      />

      {isReadOnly && (
        <Banner tone="warn" icon={<Icon name="alert" size={16} />} className="st-mb-4">
          当前角色「{labelOf(ROLE_LABEL, session?.role ?? "")}」只读, 仅管理员 / 老板可修改系统参数
        </Banner>
      )}

      <Card>
        <CardHeader
          title="系统参数"
          description={isReadOnly ? "只读" : "拖动手柄可排序, 拖到行上/下调整顺序, 拖到行中改为子项"}
          extra={
            !isReadOnly && (
              <Button variant="default" size="sm" onClick={() => setShowAdd(!showAdd)}>
                {showAdd ? "取消" : `+ 新增 ${activeTab?.label}`}
              </Button>
            )
          }
        />
        <CardBody>
          {/* Tab 切换 */}
          <div className="st-tabs" role="tablist">
            {TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={tab === t.key}
                onClick={() => { setTab(t.key); setShowAdd(false); setExpanded(new Set()); }}
                className={`st-tabs__item${tab === t.key ? " is-active" : ""}`}
                title={t.hint}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="st-sub st-params-hint">
            {activeTab?.hint}
          </div>

          {/* 新增表单 */}
          {showAdd && !isReadOnly && (
            <Card className="st-mt-4">
              <CardHeader title={`新增${activeTab?.label}`} />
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
                    label="English name (可选)"
                    placeholder="English name (可选)"
                    value={newForm.nameEn}
                    onChange={(e) => setNewForm({ ...newForm, nameEn: e.target.value })}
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

          {/* 表头 + 树状行 */}
          <div className="st-tree st-mt-4">
            <div className="st-tree__head">
              <span />
              <span />
              <span>Code</span>
              <span>中文</span>
              <span>English</span>
              <span>状态</span>
              <span className="st-tree__head-action">操作</span>
            </div>

            {topLevel.length === 0 && !loading && (
              <div className="st-tree__row">
                <span />
                <span />
                <span className="st-sub">暂无数据</span>
                <span />
                <span />
                <span />
                <span />
              </div>
            )}
            <div className="st-tree__body">
              {topLevel.map((it) => renderRow(it, 0))}
              {reordering && (
                <div className="st-tree__mask">排序中...</div>
              )}
            </div>
          </div>

          {error && (
            <Banner tone="danger" icon={<Icon name="x-circle" size={16} />} className="st-mt-4">
              {error}
            </Banner>
          )}

          <div className="st-updated">
            共 {items.length} 个 {expanded.size > 0 && `· 展开 ${expanded.size} 个父节点`}
          </div>
        </CardBody>
      </Card>
    </div>
  );
}
