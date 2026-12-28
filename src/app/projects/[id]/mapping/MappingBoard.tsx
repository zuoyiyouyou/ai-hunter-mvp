// AI Hunter · R1 Mapping 列表页 client 组件 (2026-09-02 M5 P4 R1)
// 交互: 加公司 / 加目标 / 改状态 / promote / maimai 导入
// 风格: 设计系统组件层 (ds-btn / ds-tag / ds-field__control) + 语义色调

"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { Button, Card, CardBody, CardHeader, Field, PageHeader, Tag } from "@/components/ds";
import type { TagTone } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";

interface Target {
  id: string;
  name: string;
  currentRole: string | null;
  contact: string | null;
  source: string | null;
  status: string;
  candidateId: string | null;
  note: string | null;
  tags: string | null;  // M5 P4 R1 阶段三-4 (2026-09-03): JSON 数组字符串
  updatedAt: string;
}
interface Company {
  id: string;
  name: string;
  priority: number;
  note: string | null;
  createdAt: string;
  targets: Target[];
}
interface Stats {
  total: number;
  untouched: number;
  contacted: number;
  interested: number;
  recommended: number;
  rejected: number;
  promoted: number;
}
interface Labels {
  STATUS_LABEL: Record<string, string>;
  STATUS_TONE: Record<string, TagTone>;
  PRIORITY_LABEL: Record<number, string>;
}

const STATUS_TRANSITIONS: Record<string, string[]> = {
  untouched: ["contacted", "rejected"],
  contacted: ["interested", "rejected"],
  interested: ["rejected"],
  rejected: ["contacted"],
  recommended: [],  // 终态, 只能由 promote 设置
};

// 角色名只做展示层翻译, 权限判断仍用原始 role。
const ROLE_LABEL: Record<string, string> = {
  admin: "管理员",
  leader: "主管",
  advisor: "顾问",
  boss: "老板",
  finance: "财务",
};

// 目标人选来源展示, 未知值原样显示。
const SOURCE_LABEL: Record<string, string> = {
  manual: "手动录入",
  maimai: "脉脉",
  boss: "Boss 直聘",
  liepin: "猎聘",
  referral: "内推",
};

export function MappingBoard({
  project,
  companies: initialCompanies,
  stats: initialStats,
  labels,
  canWrite,
  accessRole,
}: {
  project: { id: string; title: string; stage: string };
  companies: Company[];
  stats: Stats;
  labels: Labels;
  // M5 P4 #3 R1 RBAC (2026-09-02): server 算的写权限, 传过来控制按钮 disabled
  canWrite: boolean;
  accessRole: string;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [companies, setCompanies] = useState(initialCompanies);
  const [stats] = useState(initialStats);

  // 加公司表单
  const [showAddCompany, setShowAddCompany] = useState(false);
  const [newCompany, setNewCompany] = useState({ name: "", priority: 2, note: "" });
  // 加目标表单 (按 companyId)
  const [addTargetFor, setAddTargetFor] = useState<string | null>(null);
  const [newTarget, setNewTarget] = useState({ name: "", currentRole: "", contact: "", source: "manual" });
  // maimai 导入
  const [showMaimaiImport, setShowMaimaiImport] = useState(false);
  const [maimaiJson, setMaimaiJson] = useState("");
  const [maimaiResult, setMaimaiResult] = useState<any>(null);

  // 通用 fetch helper
  async function api<T = any>(url: string, init?: RequestInit): Promise<T> {
    const r = await fetch(url, { headers: { "Content-Type": "application/json" }, ...init });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.message || data.error || `HTTP ${r.status}`);
    return data;
  }

  function reload() {
    startTransition(() => router.refresh());
  }

  // === 加公司 ===
  async function handleAddCompany() {
    if (!newCompany.name.trim()) return;
    try {
      await api(`/api/projects/${project.id}/mapping/companies`, {
        method: "POST",
        body: JSON.stringify(newCompany),
      });
      setNewCompany({ name: "", priority: 2, note: "" });
      setShowAddCompany(false);
      reload();
    } catch (e: any) {
      alert(`加公司失败: ${e.message}`);
    }
  }

  // === 加目标 ===
  async function handleAddTarget(companyId: string) {
    if (!newTarget.name.trim()) return;
    try {
      await api(`/api/mapping/companies/${companyId}/targets`, {
        method: "POST",
        body: JSON.stringify({
          ...newTarget,
          currentRole: newTarget.currentRole || undefined,
          contact: newTarget.contact || undefined,
        }),
      });
      setNewTarget({ name: "", currentRole: "", contact: "", source: "manual" });
      setAddTargetFor(null);
      reload();
    } catch (e: any) {
      alert(`加目标失败: ${e.message}`);
    }
  }

  // === 编辑公司 ===
  const [editingCompanyId, setEditingCompanyId] = useState<string | null>(null);
  const [editCompany, setEditCompany] = useState({ name: "", priority: 2, note: "" });
  function startEditCompany(c: Company) {
    setEditingCompanyId(c.id);
    setEditCompany({ name: c.name, priority: c.priority, note: c.note ?? "" });
  }
  async function handleEditCompany() {
    if (!editingCompanyId) return;
    try {
      await api(`/api/mapping/companies/${editingCompanyId}`, {
        method: "PATCH",
        body: JSON.stringify(editCompany),
      });
      setEditingCompanyId(null);
      reload();
    } catch (e: any) {
      alert(`编辑公司失败: ${e.message}`);
    }
  }

  // === 删除公司 ===
  async function handleDeleteCompany(c: Company) {
    if (!confirm(`确认删除公司「${c.name}」? 该公司下 ${c.targets.length} 个目标也会一并删除, 不可恢复!`)) return;
    try {
      const r = await api<any>(`/api/mapping/companies/${c.id}`, { method: "DELETE" });
      alert(`已删除「${r.deleted.companyName}」, 联动删除 ${r.deleted.targetsDeleted} 个目标`);
      reload();
    } catch (e: any) {
      alert(`删除公司失败: ${e.message}`);
    }
  }

  // === 删除 target ===
  async function handleDeleteTarget(t: Target) {
    if (!confirm(`确认删除目标「${t.name}」? 不可恢复!`)) return;
    try {
      await api(`/api/mapping/targets/${t.id}`, { method: "DELETE" });
      reload();
    } catch (e: any) {
      alert(`删除目标失败: ${e.message}`);
    }
  }

  // === 改状态 ===
  async function handleStatusChange(targetId: string, newStatus: string) {
    try {
      await api(`/api/mapping/targets/${targetId}`, {
        method: "PATCH",
        body: JSON.stringify({ status: newStatus }),
      });
      // 本地乐观更新
      setCompanies((prev) =>
        prev.map((c) => ({
          ...c,
          targets: c.targets.map((t) => (t.id === targetId ? { ...t, status: newStatus } : t)),
        }))
      );
    } catch (e: any) {
      alert(`改状态失败: ${e.message}`);
    }
  }

  // === Promote (M5 P4 R1 阶段三-3 2026-09-03: Mapping → R2 联动 — autoRecommend flag) ===
  const [autoRecommend, setAutoRecommend] = useState(true);

  // === Tag 编辑 (M5 P4 R1 阶段三-4 2026-09-03) ===
  function parseTags(json: string | null): string[] {
    if (!json) return [];
    try {
      const arr = JSON.parse(json);
      return Array.isArray(arr) ? arr.map((s) => String(s)) : [];
    } catch { return []; }
  }
  async function handleAddTag(targetId: string, currentTagsJson: string | null, tag: string) {
    const trimmed = tag.trim();
    if (!trimmed) return;
    const current = parseTags(currentTagsJson);
    if (current.includes(trimmed)) return;
    try {
      await api(`/api/mapping/targets/${targetId}`, {
        method: "PATCH",
        body: JSON.stringify({ tags: [...current, trimmed] }),
      });
      reload();
    } catch (e: any) {
      alert(`加标签失败: ${e.message}`);
    }
  }
  async function handleRemoveTag(targetId: string, currentTagsJson: string | null, tag: string) {
    const current = parseTags(currentTagsJson).filter((x) => x !== tag);
    try {
      await api(`/api/mapping/targets/${targetId}`, {
        method: "PATCH",
        body: JSON.stringify({ tags: current }),
      });
      reload();
    } catch (e: any) {
      alert(`删标签失败: ${e.message}`);
    }
  }

  // === CSV 导出 (M5 P4 R1 阶段三-4 2026-09-03) ===
  function handleExportCsv() {
    window.open(`/api/mapping/export?projectId=${project.id}`, "_blank");
  }

  async function handlePromote(targetId: string) {
    if (!confirm("确认转正式候选人? 会走查重, 命中会拒建候选人。")) return;
    try {
      const result = await api<any>(`/api/mapping/targets/${targetId}/promote`, {
        method: "POST",
        body: JSON.stringify({ autoRecommend }),
      });
      if (result.isDuplicate) {
        alert(`查重命中! 已有候选人: ${result.matchInfo?.candidate?.name ?? "未知"}, 匹配字段: ${result.matchInfo?.matchFields?.join(", ")}`);
        return;
      }
      const recInfo = result.recommendation
        ? "\n→ 已同步生成推荐报告"
        : "\n→ 未生成推荐报告";
      alert(`已转为候选人: ${result.candidate?.name}${recInfo}`);
      reload();
    } catch (e: any) {
      alert(`转候选人失败: ${e.message}`);
    }
  }

  // === maimai 导入 ===
  async function handleMaimaiImport() {
    if (!maimaiJson.trim()) return;
    let parsed: any;
    try { parsed = JSON.parse(maimaiJson); }
    catch { alert("JSON 解析失败, 请检查格式"); return; }
    try {
      const result = await api<any>(`/api/mapping/import/maimai`, {
        method: "POST",
        body: JSON.stringify({ projectId: project.id, companies: parsed.companies ?? [] }),
      });
      setMaimaiResult(result);
      reload();
    } catch (e: any) {
      alert(`导入失败: ${e.message}`);
    }
  }

  const funnelStages = [
    { key: "untouched", label: labels.STATUS_LABEL.untouched, count: stats.untouched, tone: labels.STATUS_TONE.untouched },
    { key: "contacted", label: labels.STATUS_LABEL.contacted, count: stats.contacted, tone: labels.STATUS_TONE.contacted },
    { key: "interested", label: labels.STATUS_LABEL.interested, count: stats.interested, tone: labels.STATUS_TONE.interested },
    { key: "recommended", label: labels.STATUS_LABEL.recommended, count: stats.recommended, tone: labels.STATUS_TONE.recommended },
    { key: "rejected", label: labels.STATUS_LABEL.rejected, count: stats.rejected, tone: labels.STATUS_TONE.rejected },
  ];

  return (
    <div className="pg-page">
      <PageHeader
        title={`${project.title} · Mapping`}
        description={
          <div className="pg-muted">
            挖角地图 · 共 {stats.total} 人 · 已触达 {stats.contacted} · 有意向 {stats.interested} · 已推荐 {stats.recommended}
          </div>
        }
        actions={
          <div className="pg-row">
            {/* M5 P4 R1 阶段三-3 (2026-09-03): Promote 后自动建 R2 推荐报告 (默认勾上) */}
            {canWrite && (
              <label className="pg-check" title="转候选人后自动生成推荐报告 (默认勾上, 不勾则只建候选人)">
                <input
                  type="checkbox"
                  checked={autoRecommend}
                  onChange={(e) => setAutoRecommend(e.target.checked)}
                />
                转候选人后自动生成推荐报告
              </label>
            )}
            {/* M5 P4 R1 阶段三-4 (2026-09-03): CSV 导出 */}
            <Button
              variant="default"
              size="sm"
              onClick={handleExportCsv}
              icon={<Icon name="download" size={14} />}
              title="导出 Mapping 为 CSV (Excel 直接打开)"
            >
              导出 CSV
            </Button>
            {/* M5 P4 #3 R1 RBAC (2026-09-02): 只读角色 (boss/finance/无权限) 显示 banner + 禁用所有写按钮 */}
            {!canWrite && (
              <Tag tone="warn" size="sm" title="您的角色没有 Mapping 写权限">
                只读 ({ROLE_LABEL[accessRole] || accessRole})
              </Tag>
            )}
            <Button
              variant="default"
              size="sm"
              onClick={() => setShowMaimaiImport((v) => !v)}
              disabled={!canWrite}
              icon={<Icon name="download" size={14} />}
              title={canWrite ? "导入脉脉采集结果" : "只读角色, 不可导入"}
            >
              脉脉导入
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => setShowAddCompany((v) => !v)}
              disabled={!canWrite}
              icon={<Icon name="plus" size={14} />}
              title={canWrite ? "加目标公司" : "只读角色, 不可加公司"}
            >
              加目标公司
            </Button>
          </div>
        }
      />

      {/* 覆盖率统计条 + 转化漏斗 (M5 P4 R1 阶段三-2 2026-09-03) */}
      <Card className="pg-mb-4">
        <CardBody>
          <div className="pg-map__stats">
            <Stat n={stats.total} label="总目标" tone="neutral" />
            <Stat n={stats.untouched} label="未触达" tone={labels.STATUS_TONE.untouched} />
            <Stat n={stats.contacted} label="已沟通" tone={labels.STATUS_TONE.contacted} />
            <Stat n={stats.interested} label="有意向" tone={labels.STATUS_TONE.interested} />
            <Stat n={stats.recommended} label="已推荐" tone={labels.STATUS_TONE.recommended} />
            <Stat n={stats.rejected} label="已淘汰" tone={labels.STATUS_TONE.rejected} />
            <Stat n={stats.promoted} label="已转候选人" tone="accent" />
            <Stat
              n={stats.recommended > 0 ? Math.round((stats.promoted / stats.recommended) * 100) : 0}
              label="转候选人率 %"
              tone="ok"
            />
          </div>
          {/* 横向漏斗条 */}
          {stats.total > 0 && (
            <div className="pg-funnel pg-mt-3">
              {funnelStages.map((s) => {
                if (s.count === 0) return null;
                const pct = (s.count / stats.total) * 100;
                return (
                  <div
                    key={s.key}
                    className={`pg-funnel__seg pg-funnel__seg--${s.tone}`}
                    style={{ width: `${pct}%` }}
                    title={`${s.label}: ${s.count} (${pct.toFixed(1)}%)`}
                  >
                    {pct > 8 ? s.count : ""}
                  </div>
                );
              })}
            </div>
          )}
        </CardBody>
      </Card>

      {/* maimai 导入面板 */}
      {showMaimaiImport && (
        <Card className="pg-mb-4">
          <CardHeader title="脉脉采集结果 (JSON 格式)" />
          <CardBody>
            <textarea
              className="ds-field__control pg-map__json"
              value={maimaiJson}
              onChange={(e) => setMaimaiJson(e.target.value)}
              placeholder={`{ "companies": [{ "name": "胜宏科技", "priority": 1, "targets": [{ "name": "张三", "currentRole": "HDI 生产经理" }] }] }`}
            />
            <div className="pg-row pg-mt-3">
              <Button variant="primary" size="sm" onClick={handleMaimaiImport}>
                导入
              </Button>
              <Button
                variant="default"
                size="sm"
                onClick={() => { setShowMaimaiImport(false); setMaimaiResult(null); }}
              >
                取消
              </Button>
            </div>
            {maimaiResult && (
              <div className="pg-notice pg-notice--ok pg-mt-3">
                <Icon name="check-circle" size={14} />
                <span>
                  新建 {maimaiResult.summary?.companiesCreated} 家公司, {maimaiResult.summary?.targetsCreated} 个目标; 已存在 {maimaiResult.summary?.companiesExisted}/{maimaiResult.summary?.targetsExisted}; 跳过 {maimaiResult.summary?.targetsSkipped}
                </span>
              </div>
            )}
            {maimaiResult?.errors?.length > 0 && (
              <div className="pg-notice pg-notice--warn pg-mt-2">
                <Icon name="alert" size={14} />
                <span>{maimaiResult.errors.length} 个错误, 详见服务端日志</span>
              </div>
            )}
          </CardBody>
        </Card>
      )}

      {/* 加公司面板 */}
      {showAddCompany && (
        <Card className="pg-mb-4">
          <CardHeader title="加目标公司" />
          <CardBody>
            <div className="pg-map__add">
              <input
                className="ds-field__control pg-grow"
                placeholder="公司名 (如 胜宏科技)"
                value={newCompany.name}
                onChange={(e) => setNewCompany({ ...newCompany, name: e.target.value })}
              />
              <select
                className="ds-field__control pg-field-narrow"
                value={newCompany.priority}
                onChange={(e) => setNewCompany({ ...newCompany, priority: Number(e.target.value) })}
              >
                {Object.entries(labels.PRIORITY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
              <input
                className="ds-field__control pg-grow"
                placeholder="备注 (可选)"
                value={newCompany.note}
                onChange={(e) => setNewCompany({ ...newCompany, note: e.target.value })}
              />
              <Button variant="primary" onClick={handleAddCompany}>
                保存
              </Button>
            </div>
          </CardBody>
        </Card>
      )}

      {/* 公司 + 目标列表 */}
      {companies.length === 0 ? (
        <Card>
          <CardBody>
            <p className="pg-muted pg-map__empty">暂无目标公司, 点「加目标公司」或「脉脉导入」开始</p>
          </CardBody>
        </Card>
      ) : (
        <div className="pg-stack">
          {companies.map((c) => (
            <Card key={c.id}>
              <CardBody>
                <div className="pg-map__co-head">
                  <div className="pg-grow">
                    {editingCompanyId === c.id ? (
                      <div className="pg-map__add">
                        <input
                          className="ds-field__control pg-grow"
                          value={editCompany.name}
                          onChange={(e) => setEditCompany({ ...editCompany, name: e.target.value })}
                          placeholder="公司名"
                        />
                        <select
                          className="ds-field__control pg-field-narrow"
                          value={editCompany.priority}
                          onChange={(e) => setEditCompany({ ...editCompany, priority: Number(e.target.value) })}
                        >
                          {Object.entries(labels.PRIORITY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                        </select>
                        <input
                          className="ds-field__control pg-grow"
                          value={editCompany.note}
                          onChange={(e) => setEditCompany({ ...editCompany, note: e.target.value })}
                          placeholder="备注"
                        />
                        <Button variant="primary" size="sm" onClick={handleEditCompany}>
                          保存
                        </Button>
                        <Button variant="default" size="sm" onClick={() => setEditingCompanyId(null)}>
                          取消
                        </Button>
                      </div>
                    ) : (
                      <>
                        <span className="pg-map__co-name">{c.name}</span>
                        <span className="pg-map__co-prio">
                          {labels.PRIORITY_LABEL[c.priority]}
                        </span>
                        {c.note && <span className="pg-muted">· {c.note}</span>}
                      </>
                    )}
                  </div>
                  <div className="pg-row">
                    <span className="pg-muted">{c.targets.length} 人</span>
                    {editingCompanyId !== c.id && (
                      <>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => startEditCompany(c)}
                          disabled={!canWrite}
                          aria-label="编辑公司"
                          title={canWrite ? "编辑公司" : "只读角色, 不可编辑"}
                          icon={<Icon name="edit" size={14} />}
                        />
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleDeleteCompany(c)}
                          disabled={!canWrite}
                          aria-label="删除公司"
                          title={canWrite ? "删除公司 (会一并删除目标)" : "只读角色, 不可删除"}
                          icon={<Icon name="trash" size={14} />}
                        />
                      </>
                    )}
                    <Button
                      variant="default"
                      size="sm"
                      onClick={() => setAddTargetFor(addTargetFor === c.id ? null : c.id)}
                      disabled={!canWrite}
                      icon={<Icon name="plus" size={14} />}
                      title={canWrite ? "加目标人选" : "只读角色, 不可加目标"}
                    >
                      加目标
                    </Button>
                  </div>
                </div>

                {addTargetFor === c.id && canWrite && (
                  <div className="pg-map__add-form">
                    <input
                      className="ds-field__control pg-grow"
                      placeholder="姓名"
                      value={newTarget.name}
                      onChange={(e) => setNewTarget({ ...newTarget, name: e.target.value })}
                    />
                    <input
                      className="ds-field__control pg-grow"
                      placeholder="现职"
                      value={newTarget.currentRole}
                      onChange={(e) => setNewTarget({ ...newTarget, currentRole: e.target.value })}
                    />
                    <input
                      className="ds-field__control pg-grow"
                      placeholder="联系方式"
                      value={newTarget.contact}
                      onChange={(e) => setNewTarget({ ...newTarget, contact: e.target.value })}
                    />
                    <Button variant="primary" size="sm" onClick={() => handleAddTarget(c.id)}>
                      保存
                    </Button>
                    <Button variant="default" size="sm" onClick={() => setAddTargetFor(null)}>
                      取消
                    </Button>
                  </div>
                )}

                {c.targets.length > 0 ? (
                  <table className="pg-map__table">
                    <thead>
                      <tr>
                        <th>姓名</th>
                        <th>现职</th>
                        <th>来源</th>
                        <th>状态</th>
                        <th>备注</th>
                        <th>标签</th>
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {c.targets.map((t) => {
                        const transitions = STATUS_TRANSITIONS[t.status] ?? [];
                        const tone = labels.STATUS_TONE[t.status] || "neutral";
                        return (
                          <tr key={t.id}>
                            <td data-label="姓名" className="pg-map__td-strong">{t.name}</td>
                            <td data-label="现职">{t.currentRole ?? "—"}</td>
                            <td data-label="来源">{t.source ? (SOURCE_LABEL[t.source] || t.source) : "—"}</td>
                            <td data-label="状态">
                              {transitions.length > 0 ? (
                                <select
                                  className="ds-field__control pg-map__status-select"
                                  value={t.status}
                                  onChange={(e) => handleStatusChange(t.id, e.target.value)}
                                  disabled={!canWrite}
                                  title={canWrite ? "切换状态" : "只读角色, 不可改状态"}
                                >
                                  <option value={t.status}>{labels.STATUS_LABEL[t.status]}</option>
                                  {transitions.map((s) => <option key={s} value={s}>→ {labels.STATUS_LABEL[s]}</option>)}
                                </select>
                              ) : (
                                <Tag tone={tone} size="sm">
                                  {labels.STATUS_LABEL[t.status]}
                                </Tag>
                              )}
                            </td>
                            <td data-label="备注" className="pg-map__td-note">{t.note ?? "—"}</td>
                            {/* M5 P4 R1 阶段三-4 (2026-09-03): 标签 chip + 编辑 */}
                            <td data-label="标签">
                              <TagChips
                                targetId={t.id}
                                tagsJson={t.tags}
                                canWrite={canWrite}
                                onAdd={handleAddTag}
                                onRemove={handleRemoveTag}
                              />
                            </td>
                            <td data-label="操作">
                              {t.candidateId ? (
                                <span className="pg-map__promoted">
                                  <Icon name="check-circle" size={12} />
                                  已转候选人
                                </span>
                              ) : (
                                <div className="pg-row">
                                  <Button
                                    variant="primary"
                                    size="sm"
                                    onClick={() => handlePromote(t.id)}
                                    disabled={!canWrite}
                                    title={canWrite ? "转正式候选人 (会走查重)" : "只读角色, 不可转为候选人"}
                                  >
                                    转候选人
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => handleDeleteTarget(t)}
                                    disabled={!canWrite}
                                    aria-label="删除目标"
                                    title={canWrite ? "删除目标" : "只读角色, 不可删除"}
                                    icon={<Icon name="trash" size={14} />}
                                  />
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                ) : (
                  <p className="pg-muted pg-map__empty">该公司暂无目标人选</p>
                )}
              </CardBody>
            </Card>
          ))}
        </div>
      )}

      {isPending && <div className="pg-map__pending">刷新中…</div>}
    </div>
  );
}

function Stat({ n, label, tone }: { n: number; label: string; tone: TagTone }) {
  return (
    <div className="pg-map__stat">
      <div className={`pg-map__stat-num pg-map__stat-num--${tone}`}>{n}</div>
      <div className="pg-muted">{label}</div>
    </div>
  );
}

// === Tag chip 组件 (M5 P4 R1 阶段三-4 2026-09-03) ===
function TagChips({ targetId, tagsJson, canWrite, onAdd, onRemove }: {
  targetId: string;
  tagsJson: string | null;
  canWrite: boolean;
  onAdd: (targetId: string, currentTagsJson: string | null, tag: string) => void;
  onRemove: (targetId: string, currentTagsJson: string | null, tag: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [newTag, setNewTag] = useState("");

  function parseTags(json: string | null): string[] {
    if (!json) return [];
    try {
      const arr = JSON.parse(json);
      return Array.isArray(arr) ? arr.map((s) => String(s)) : [];
    } catch { return []; }
  }
  const tags = parseTags(tagsJson);

  return (
    <div className="pg-map__tags">
      {tags.map((tag) => (
        <Tag key={tag} tone="accent" size="sm">
          {tag}
          {canWrite && (
            <button
              type="button"
              className="pg-tag__x"
              onClick={() => onRemove(targetId, tagsJson, tag)}
              title="删除标签"
              aria-label={`删除标签 ${tag}`}
            >
              <Icon name="close" size={10} />
            </button>
          )}
        </Tag>
      ))}
      {canWrite && (
        adding ? (
          <span className="pg-map__tag-add-form">
            <input
              className="ds-field__control pg-map__tag-input"
              autoFocus
              value={newTag}
              onChange={(e) => setNewTag(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (newTag.trim()) {
                    onAdd(targetId, tagsJson, newTag);
                    setNewTag("");
                    setAdding(false);
                  }
                } else if (e.key === "Escape") {
                  setAdding(false);
                  setNewTag("");
                }
              }}
              onBlur={() => { setAdding(false); setNewTag(""); }}
              placeholder="标签"
            />
          </span>
        ) : (
          <button
            type="button"
            className="pg-map__tag-add"
            onClick={() => setAdding(true)}
            title="加标签"
          >
            + 标签
          </button>
        )
      )}
    </div>
  );
}
