"use client";

// AI Hunter · 客户列表筛选与快捷分类 (2026-12-28 品聘借鉴 · 客户模块)
//   · 快捷分类: 全部 / 我关注的客户 (favorite) / 我的最近浏览 (ClientView, viewedAt desc)
//   · 多选筛选: 客户类型 tag (KA/PS/PRO/MPC) + 健康度 health (GOOD/FAIR/WARN/POOR)
//   · 多久未联系: 从未联系 / 超 1 个月 / 超 2 个月 / 超 3 个月 / 超 6 个月
//   · 每行带「关注」切换按钮 (ClientFavoriteButton)
// 样式: 现有 adv-* 与 ds 组件; 不新增 CSS, 不写内联 style.

import { useMemo, useState } from "react";
import Link from "next/link";
import { Card, CardBody, CardHeader, DataTable, EmptyState, Tag } from "@/components/ds";
import { Button } from "@/components/ds";
import type { TagTone } from "@/components/ds";
import { CLIENT_TAG_LABEL, labelOf } from "@/lib/labels";
import { ClientFavoriteButton } from "./ClientFavoriteButton";
import {
  CLIENT_HEALTH_LABEL,
  CONTACT_FILTER_OPTIONS,
  HEALTH_FILTER_OPTIONS,
  formatLastContact,
  matchesContactGap,
} from "./client-activity";
import type { ContactGapFilter } from "./client-activity";

export type ClientListRow = {
  id: string;
  name: string;
  tag: string;
  industry?: string | null;
  size?: string | null;
  keyContact?: string | null;
  health: string;
  favorite: boolean;
  updatedAt: string;
  lastContactAt: string | null;
};

const TAG_KEYS = ["KA", "PS", "PRO", "MPC"];

function healthTone(h: string): TagTone {
  if (h === "GOOD") return "ok";
  if (h === "WARN" || h === "FAIR") return "warn";
  if (h === "POOR") return "danger";
  return "neutral";
}

export function ClientsFilter({
  clients,
  recentViewedIds,
}: {
  clients: ClientListRow[];
  recentViewedIds: string[];
}) {
  const [shortcut, setShortcut] = useState<"all" | "favorite" | "recent">("all");
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [selectedHealths, setSelectedHealths] = useState<string[]>([]);
  const [gap, setGap] = useState<ContactGapFilter | "all">("all");
  // 以页面加载时刻为基准算「多久未联系」
  const now = useMemo(() => new Date(), []);

  const favoriteCount = useMemo(() => clients.filter((c) => c.favorite).length, [clients]);

  const filtered = useMemo(() => {
    const recentSet = new Set(recentViewedIds);
    const rows = clients.filter((c) => {
      if (shortcut === "favorite" && !c.favorite) return false;
      if (shortcut === "recent" && !recentSet.has(c.id)) return false;
      if (selectedTags.length > 0 && !selectedTags.includes(c.tag)) return false;
      if (selectedHealths.length > 0 && !selectedHealths.includes(c.health)) return false;
      if (!matchesContactGap(c.lastContactAt, gap, now)) return false;
      return true;
    });
    if (shortcut === "recent") {
      const order = new Map(recentViewedIds.map((id, idx) => [id, idx]));
      rows.sort((a, b) => (order.get(a.id) ?? 9999) - (order.get(b.id) ?? 9999));
    }
    return rows;
  }, [clients, recentViewedIds, shortcut, selectedTags, selectedHealths, gap, now]);

  function toggle(list: string[], value: string, set: (next: string[]) => void) {
    set(list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);
  }

  const hasFilter = selectedTags.length > 0 || selectedHealths.length > 0 || gap !== "all";

  function resetFilters() {
    setSelectedTags([]);
    setSelectedHealths([]);
    setGap("all");
  }

  return (
    <Card padded={false} className="adv-mb-5">
      <CardHeader
        title={`我录入的客户 · ${filtered.length} 家`}
        description="按关注 / 最近浏览 / 客户类型 / 健康度 / 多久未联系筛选"
      />
      <CardBody>
        <div className="adv-stack">
          <div className="adv-pills">
            <button
              type="button"
              className={`adv-pill${shortcut === "all" ? " adv-pill--active" : ""}`}
              onClick={() => setShortcut("all")}
            >
              全部 · {clients.length}
            </button>
            <button
              type="button"
              className={`adv-pill${shortcut === "favorite" ? " adv-pill--active" : ""}`}
              onClick={() => setShortcut("favorite")}
            >
              我关注的客户 · {favoriteCount}
            </button>
            <button
              type="button"
              className={`adv-pill${shortcut === "recent" ? " adv-pill--active" : ""}`}
              onClick={() => setShortcut("recent")}
            >
              我的最近浏览 · {recentViewedIds.length}
            </button>
          </div>

          <div className="adv-filter">
            <div className="adv-filter__row">
              <span className="adv-filter__label">客户类型</span>
              {TAG_KEYS.map((t) => (
                <label key={t} className="adv-row">
                  <input
                    type="checkbox"
                    checked={selectedTags.includes(t)}
                    onChange={() => toggle(selectedTags, t, setSelectedTags)}
                  />
                  <span>{labelOf(CLIENT_TAG_LABEL, t)}</span>
                </label>
              ))}
            </div>
            <div className="adv-filter__row">
              <span className="adv-filter__label">健康度</span>
              {HEALTH_FILTER_OPTIONS.map((h) => (
                <label key={h} className="adv-row">
                  <input
                    type="checkbox"
                    checked={selectedHealths.includes(h)}
                    onChange={() => toggle(selectedHealths, h, setSelectedHealths)}
                  />
                  <span>{CLIENT_HEALTH_LABEL[h] || h}</span>
                </label>
              ))}
            </div>
            <div className="adv-filter__row">
              <label className="adv-filter__control adv-filter__control--md">
                <span className="adv-filter__label">多久未联系</span>
                <select
                  className="ds-field__control"
                  value={gap}
                  onChange={(e) => setGap(e.target.value as ContactGapFilter | "all")}
                >
                  <option value="all">不限</option>
                  {CONTACT_FILTER_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
              {hasFilter ? (
                <Button variant="ghost" size="sm" onClick={resetFilters}>
                  清空筛选
                </Button>
              ) : null}
            </div>
          </div>

          {filtered.length === 0 ? (
            <EmptyState
              title={shortcut === "recent" ? "还没有最近浏览的客户" : "没有符合条件的客户"}
              description={
                shortcut === "recent"
                  ? "打开任意客户详情页后，会出现在这里"
                  : "调整筛选条件，或切回「全部」"
              }
            />
          ) : (
            <DataTable
              flush
              minWidth={980}
              head={
                <>
                  <th>公司</th>
                  <th>关注</th>
                  <th>标签</th>
                  <th>行业 / 规模</th>
                  <th>关键决策人</th>
                  <th>健康度</th>
                  <th>最近联系</th>
                  <th>更新时间</th>
                  <th className="adv-client-list-col-op">操作</th>
                </>
              }
              footer={`共 ${filtered.length} 家`}
            >
              {filtered.map((c) => (
                <tr key={c.id}>
                  <td data-label="公司">
                    <span className="adv-cell-name">{c.name}</span>
                  </td>
                  <td data-label="关注">
                    <ClientFavoriteButton clientId={c.id} favorite={c.favorite} size="sm" />
                  </td>
                  <td data-label="标签">
                    <Tag tone="neutral" size="sm">
                      {labelOf(CLIENT_TAG_LABEL, c.tag)}
                    </Tag>
                  </td>
                  <td data-label="行业 / 规模">
                    <div className="adv-cell-stack">
                      <span>{c.industry || "-"}</span>
                      <span className="adv-sub">{c.size || "-"}</span>
                    </div>
                  </td>
                  <td data-label="关键决策人">{c.keyContact || "-"}</td>
                  <td data-label="健康度">
                    <Tag tone={healthTone(c.health)} size="sm">
                      {CLIENT_HEALTH_LABEL[c.health] || c.health}
                    </Tag>
                  </td>
                  <td data-label="最近联系">
                    {c.lastContactAt ? (
                      <div className="adv-cell-stack">
                        <span>{new Date(c.lastContactAt).toLocaleDateString("zh-CN")}</span>
                        <span className="adv-sub">{formatLastContact(c.lastContactAt, now)}</span>
                      </div>
                    ) : (
                      <Tag tone="neutral" size="sm">
                        从未联系
                      </Tag>
                    )}
                  </td>
                  <td data-label="更新时间">
                    <span className="adv-sub">
                      {new Date(c.updatedAt).toLocaleDateString("zh-CN")}
                    </span>
                  </td>
                  <td data-label="操作">
                    <div className="adv-cell-actions">
                      <Link
                        href={`/advisor/clients/${c.id}`}
                        className="ds-btn ds-btn--default ds-btn--sm"
                      >
                        详情
                      </Link>
                      <Link
                        href={`/advisor/clients/${c.id}/edit`}
                        className="ds-btn ds-btn--default ds-btn--sm"
                      >
                        编辑
                      </Link>
                    </div>
                  </td>
                </tr>
              ))}
            </DataTable>
          )}
        </div>
      </CardBody>
    </Card>
  );
}

export default ClientsFilter;
