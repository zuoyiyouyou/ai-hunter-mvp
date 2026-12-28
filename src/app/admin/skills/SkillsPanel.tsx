"use client";

// AI Hunter · Admin Skills 管理面板 (client)
// 上传 zip (XHR 带进度) / 列表 / 启用开关 / 角色权限 / 删除二次确认
// 视觉: 设计系统 v2 (ds-* 组件) + pages/admin.css

import { useEffect, useRef, useState } from "react";
import {
  Banner,
  Button,
  Card,
  CardBody,
  CardHeader,
  DataTable,
  EmptyState,
  Field,
  Tag,
} from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import { ROLE_LABEL, labelOf } from "@/lib/labels";

interface SkillRow {
  name: string;
  description: string;
  builtin: boolean;
  enabled: boolean;
  roles: string[];
  category?: string;
  files?: number;
  sizeBytes?: number;
  version?: string;
  uploadedAt?: string | null;
  uploadedBy?: string | null;
  uploadedByName?: string | null;
}

const ROLES = ["advisor", "leader", "boss", "admin", "finance"] as const;

function formatBytes(n?: number): string {
  if (typeof n !== "number" || n < 0) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function truncate(s: string, max: number): string {
  if (!s) return "—";
  return s.length > max ? s.slice(0, max) + "..." : s;
}

export function SkillsPanel() {
  const [skills, setSkills] = useState<SkillRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);

  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadPct, setUploadPct] = useState(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [busyName, setBusyName] = useState<string | null>(null);

  async function loadAll() {
    setLoading(true);
    setErr(null);
    try {
      const res = await fetch("/api/admin/skills");
      if (res.status === 403) {
        setForbidden(true);
        return;
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data?.message || data?.error || `加载失败 (${res.status})`);
      setSkills(Array.isArray(data.skills) ? data.skills : []);
    } catch (e: any) {
      setErr(e?.message || String(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  function uploadSkill() {
    if (!file) {
      setErr("请先选择要上传的 .zip 文件");
      return;
    }
    setUploading(true);
    setUploadPct(0);
    setErr(null);
    setInfo(null);

    const fd = new FormData();
    fd.append("file", file);

    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/admin/skills");
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        setUploadPct(Math.round((ev.loaded / ev.total) * 100));
      }
    };
    xhr.onload = () => {
      setUploading(false);
      let data: any = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        data = null;
      }
      if (xhr.status === 403) {
        setForbidden(true);
        return;
      }
      if (xhr.status >= 200 && xhr.status < 300 && data?.ok) {
        setInfo(`已导入 skill「${data.skill?.name || ""}」`);
        setFile(null);
        setUploadPct(0);
        if (fileInputRef.current) fileInputRef.current.value = "";
        loadAll();
        return;
      }
      if (xhr.status === 413) {
        setErr(data?.message || "上传内容超过 2MB 上限");
        return;
      }
      setErr(data?.message || `上传失败 (${xhr.status})`);
    };
    xhr.onerror = () => {
      setUploading(false);
      setErr("上传失败：网络错误");
    };
    xhr.send(fd);
  }

  async function patchSkill(s: SkillRow, patch: { enabled?: boolean; roles?: string[] }) {
    setBusyName(s.name);
    setErr(null);
    setInfo(null);
    try {
      const res = await fetch(`/api/admin/skills/${encodeURIComponent(s.name)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.message || data?.error || `更新失败 (${res.status})`);
      setInfo(`已更新 skill「${s.name}」`);
      await loadAll();
    } catch (e: any) {
      setErr(e?.message || String(e));
    } finally {
      setBusyName(null);
    }
  }

  async function deleteSkill(s: SkillRow) {
    if (!confirm(`确认删除导入 skill「${s.name}」？将同时删除其目录与配置，不可恢复。`)) return;
    setBusyName(s.name);
    setErr(null);
    setInfo(null);
    try {
      const res = await fetch(`/api/admin/skills/${encodeURIComponent(s.name)}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.message || data?.error || `删除失败 (${res.status})`);
      setInfo(`已删除 skill「${s.name}」`);
      await loadAll();
    } catch (e: any) {
      setErr(e?.message || String(e));
    } finally {
      setBusyName(null);
    }
  }

  function toggleRole(s: SkillRow, role: string) {
    const next = s.roles.includes(role)
      ? s.roles.filter((r) => r !== role)
      : [...s.roles, role];
    patchSkill(s, { roles: next });
  }

  if (forbidden) {
    return (
      <Card className="adm-forbidden">
        <CardBody>
          <div className="adm-forbidden__code">403</div>
          <h2 className="adm-forbidden__title">需要 admin 权限</h2>
          <p className="adm-forbidden__desc">
            Skills 管理仅系统管理员可访问。请联系系统管理员申请权限，或返回首页。
          </p>
        </CardBody>
      </Card>
    );
  }

  const builtinCount = skills.filter((s) => s.builtin).length;
  const importedCount = skills.length - builtinCount;

  return (
    <div className="adm-stack">
      {err && (
        <Banner
          tone="danger"
          title="操作失败"
          icon={<Icon name="x-circle" size={16} />}
          action={
            <Button variant="ghost" size="sm" onClick={() => setErr(null)}>
              关闭
            </Button>
          }
        >
          {err}
        </Banner>
      )}
      {info && (
        <Banner
          tone="ok"
          title="操作成功"
          icon={<Icon name="check-circle" size={16} />}
          action={
            <Button variant="ghost" size="sm" onClick={() => setInfo(null)}>
              关闭
            </Button>
          }
        >
          {info}
        </Banner>
      )}

      <Card>
        <CardHeader
          title="上传 skill 包"
          description="zip 内需包含 SKILL.md（frontmatter 含 name、description），可选 references 目录；仅支持 .md .txt .json .yaml .yml .csv，单文件不超过 300KB，解压总量不超过 1MB"
        />
        <CardBody>
          <Field
            label="skill 包（.zip）"
            hint="导入后只注册为只读文本 skill，绝不执行包内脚本；与内置 skill 重名或与已导入 skill 重名会被拒绝"
          >
            <div className="adm-row">
              <input
                ref={fileInputRef}
                type="file"
                accept=".zip,application/zip"
                className="ds-field__control"
                disabled={uploading}
                onChange={(e) => setFile(e.target.files?.[0] || null)}
              />
              <Button
                variant="primary"
                onClick={uploadSkill}
                disabled={uploading || !file}
                loading={uploading}
              >
                {uploading ? `上传中 ${uploadPct}%` : "上传并安装"}
              </Button>
            </div>
          </Field>
        </CardBody>
      </Card>

      <Card padded={false}>
        <CardHeader
          title={`Skills 列表 · ${skills.length} 个`}
          description={`内置 ${builtinCount} 个 · 导入 ${importedCount} 个`}
          extra={
            <Button variant="default" size="sm" onClick={loadAll} disabled={loading}>
              {loading ? "刷新中..." : "刷新"}
            </Button>
          }
        />
        <CardBody>
          {skills.length === 0 ? (
            <EmptyState
              icon={<Icon name="robot" size={24} />}
              title="暂无 skill"
              description="上传 zip 包后，导入的 skill 会出现在这里并动态注册给小有"
            />
          ) : (
            <DataTable
              flush
              minWidth={1040}
              head={
                <>
                  <th>名称</th>
                  <th>描述</th>
                  <th>来源</th>
                  <th>文件 / 大小</th>
                  <th>启用</th>
                  <th>角色权限</th>
                  <th>操作</th>
                </>
              }
              footer={`共 ${skills.length} 个 skill（内置 ${builtinCount} · 导入 ${importedCount}）`}
            >
              {skills.map((s) => (
                <tr key={`${s.builtin ? "builtin" : "imported"}-${s.name}`}>
                  <td data-label="名称">
                    <span className="adm-cell-stack">
                      <span className="adm-cell-name">{s.name}</span>
                      {s.uploadedAt ? (
                        <span className="adm-sub">
                          {s.uploadedByName || s.uploadedBy || "—"} ·{" "}
                          {new Date(s.uploadedAt).toLocaleString("zh-CN", { hour12: false })}
                        </span>
                      ) : null}
                    </span>
                  </td>
                  <td data-label="描述">
                    <span title={s.description}>{truncate(s.description, 56)}</span>
                  </td>
                  <td data-label="来源">
                    {s.builtin ? (
                      <Tag tone="neutral" size="sm">内置</Tag>
                    ) : (
                      <Tag tone="accent" size="sm">导入</Tag>
                    )}
                  </td>
                  <td data-label="文件 / 大小">
                    <span className="adm-sub">
                      {s.files ?? 0} 个 · {formatBytes(s.sizeBytes)}
                    </span>
                  </td>
                  <td data-label="启用">
                    {s.builtin ? (
                      <Tag tone="ok" size="sm">内置启用</Tag>
                    ) : (
                      <Button
                        variant={s.enabled ? "default" : "primary"}
                        size="sm"
                        disabled={busyName === s.name}
                        onClick={() => patchSkill(s, { enabled: !s.enabled })}
                      >
                        {s.enabled ? "停用" : "启用"}
                      </Button>
                    )}
                  </td>
                  <td data-label="角色权限">
                    {s.builtin ? (
                      <span className="adm-sub">
                        {s.roles.length === 0
                          ? "所有角色"
                          : s.roles.map((r) => labelOf(ROLE_LABEL, r)).join(" / ")}
                      </span>
                    ) : (
                      <div className="adm-row">
                        {ROLES.map((role) => (
                          <label
                            key={role}
                            className="adm-check"
                          >
                            <input
                              type="checkbox"
                              checked={s.roles.includes(role)}
                              disabled={busyName === s.name}
                              onChange={() => toggleRole(s, role)}
                            />
                            <span>{labelOf(ROLE_LABEL, role)}</span>
                          </label>
                        ))}
                        {s.roles.length === 0 ? (
                          <span className="adm-sub">（不选 = 所有角色可用）</span>
                        ) : null}
                      </div>
                    )}
                  </td>
                  <td data-label="操作">
                    {s.builtin ? (
                      <span className="adm-sub">不可修改</span>
                    ) : (
                      <Button
                        variant="danger"
                        size="sm"
                        icon={<Icon name="trash" size={16} />}
                        disabled={busyName === s.name}
                        onClick={() => deleteSkill(s)}
                      >
                        删除
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </DataTable>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
