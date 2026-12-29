// AI Hunter · P1-2 推荐报告 新建页
//
// 路径: /fcg-recommend/new
// 实战: client component, 两种方式二选一:
//   - AI 自动生成 → POST /api/fcg-recommend (7 段结构, 60-120s)
//   - 上传已有推荐报告 → POST /api/fcg-recommend/upload (multipart, 关联候选人附件)
// 设计: 设计系统 v2 —— PageHeader + Card + Input/Select/Button

"use client";

import { useState, useEffect, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { PageHeader, Card, CardBody, Input, Select, Button, Banner, Tabs } from "@/components/ds";

const SAMPLE_RESUME = `张三
手机: 138****0000
邮箱: （示例）
教育背景:
2014-2018 清华大学 计算机科学学士
2018-2020 清华大学 软件工程硕士
工作经历:
2020-2023 字节跳动 高级后端工程师
2023-至今 蚂蚁集团 技术专家
技能: Go, Python, Kubernetes, MySQL, Redis, 微服务架构
项目: 抖音电商后端架构重构, 蚂蚁链智能合约平台`;

const MAX_UPLOAD_FILES = 5;
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

export default function NewFcgReportPage() {
  const router = useRouter();
  // 支持从候选人详情「推荐报告」带参进入: /fcg-recommend/new?candidateId=&projectId=
  const searchParams = useSearchParams();
  const urlCandidateId = searchParams?.get("candidateId") || "";
  const urlProjectId = searchParams?.get("projectId") || "";

  const [candidates, setCandidates] = useState<Array<{ id: string; name: string; currentCompany: string; currentPosition: string }>>([]);
  const [projects, setProjects] = useState<Array<{ id: string; title: string; clientName: string }>>([]);
  const [form, setForm] = useState({
    candidateId: urlCandidateId,
    projectId: urlProjectId,
    clientName: "",
    jobTitle: "",
    rawResumeText: "",
    projectContext: "",
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadingList, setLoadingList] = useState(true);

  // 2026-12-29: 报告来源 —— AI 生成 (默认) 或直接上传做好的推荐报告附件
  const [mode, setMode] = useState<"ai" | "upload">("ai");
  const [uploadFiles, setUploadFiles] = useState<File[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // 加载候选人和项目
  useEffect(() => {
    async function load() {
      try {
        const [candRes, projRes] = await Promise.all([
          fetch("/api/candidates?limit=50").then((r) => (r.ok ? r.json() : null)).catch(() => null),
          fetch("/api/projects/search?keyword=").then((r) => (r.ok ? r.json() : null)).catch(() => null),
        ]);
        const cs = candRes?.items || candRes?.candidates || [];
        setCandidates(cs.map((c: any) => ({ id: c.id, name: c.name, currentCompany: c.currentCompany || "", currentPosition: c.currentPosition || "" })));
        const ps = projRes?.projects || [];
        setProjects(ps.map((p: any) => ({ id: p.id, title: p.title, clientName: p.clientName || "" })));
        // 从候选人详情带 projectId 进来: 用项目客户名/岗位名预填 (用户仍可改)
        if (urlProjectId) {
          const p = ps.find((x: any) => x.id === urlProjectId);
          if (p) {
            setForm((f) => ({
              ...f,
              projectId: urlProjectId,
              clientName: f.clientName || p.clientName || "",
              jobTitle: f.jobTitle || p.title || "",
            }));
          }
        }
      } catch (e) {
        // 静默失败, 用户手填
      } finally {
        setLoadingList(false);
      }
    }
    load();
  }, [urlProjectId]);

  // 从候选人详情带 candidateId 进来: 自动预填该候选人的简历原文
  useEffect(() => {
    if (!urlCandidateId) return;
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch(`/api/candidates/${encodeURIComponent(urlCandidateId)}`)
          .then((res) => (res.ok ? res.json() : null))
          .catch(() => null);
        if (cancelled) return;
        const text = r?.rawResumeText || r?.rawResume || "";
        setForm((f) => ({
          ...f,
          candidateId: urlCandidateId,
          // 接口上限 10000 字符, 超出截断避免提交时被拒
          rawResumeText: f.rawResumeText || (text ? String(text).slice(0, 10000) : ""),
        }));
      } catch {
        if (!cancelled) setForm((f) => ({ ...f, candidateId: urlCandidateId }));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [urlCandidateId]);

  // 选候选人自动填简历文本
  async function handleSelectCandidate(id: string) {
    setForm((f) => ({ ...f, candidateId: id }));
    if (!id) return;
    try {
      const r = await fetch(`/api/candidates/${encodeURIComponent(id)}`)
        .then((res) => (res.ok ? res.json() : null))
        .catch(() => null);
      const text = r?.rawResumeText || r?.rawResume || "";
      if (text) {
        setForm((f) => ({ ...f, rawResumeText: String(text).slice(0, 10000) }));
      }
    } catch {
      // ignore
    }
  }

  // 选项目: 客户名/岗位名为空时用项目预填 (职位分析与 JD 由服务端按 projectId 自动带入)
  function handleSelectProject(pid: string) {
    const p = projects.find((x) => x.id === pid);
    setForm((f) => ({
      ...f,
      projectId: pid,
      clientName: f.clientName || p?.clientName || "",
      jobTitle: f.jobTitle || p?.title || "",
    }));
  }

  // 选择要上传的推荐报告文件 (最多 MAX_UPLOAD_FILES 个, 同名同大小去重)
  function handlePickFiles(list: FileList | null) {
    if (!list || list.length === 0) return;
    setError(null);
    const picked = Array.from(list);
    setUploadFiles((prev) => {
      const merged = [...prev];
      for (const f of picked) {
        if (merged.length >= MAX_UPLOAD_FILES) break;
        if (!merged.some((x) => x.name === f.name && x.size === f.size && x.lastModified === f.lastModified)) {
          merged.push(f);
        }
      }
      return merged;
    });
  }

  function handleRemoveFile(idx: number) {
    setUploadFiles((prev) => prev.filter((_, i) => i !== idx));
  }

  // AI 生成: 调 /api/fcg-recommend
  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (!form.candidateId || !form.clientName.trim() || !form.jobTitle.trim() || !form.rawResumeText.trim()) {
      setError("请填写候选人 / 客户 / 岗位 / 简历文本");
      return;
    }

    setLoading(true);
    try {
      const res = await fetch("/api/fcg-recommend", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          candidateId: form.candidateId,
          projectId: form.projectId || undefined,
          clientName: form.clientName.trim(),
          jobTitle: form.jobTitle.trim(),
          rawResumeText: form.rawResumeText,
          projectContext: form.projectContext.trim() || undefined,
        }),
      });
      const j = await res.json();
      if (!res.ok || !j.ok) {
        throw new Error(j.message || j.error || `HTTP ${res.status}`);
      }
      // 跳到详情页
      router.push(`/fcg-recommend/${j.reportId}`);
    } catch (e: any) {
      setError(e.message || "生成失败");
      setLoading(false);
    }
  }

  // 上传已有推荐报告: 调 /api/fcg-recommend/upload (multipart)
  async function handleUploadSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (!form.candidateId) {
      setError("请选择候选人");
      return;
    }
    if (uploadFiles.length === 0) {
      setError("请选择要上传的推荐报告文件 (PDF / Word 等)");
      return;
    }
    const tooLarge = uploadFiles.find((f) => f.size > MAX_UPLOAD_BYTES);
    if (tooLarge) {
      setError(`文件「${tooLarge.name}」超过 20MB 上限`);
      return;
    }

    setLoading(true);
    try {
      const fd = new FormData();
      fd.append("candidateId", form.candidateId);
      if (form.projectId) fd.append("projectId", form.projectId);
      if (form.clientName.trim()) fd.append("clientName", form.clientName.trim());
      if (form.jobTitle.trim()) fd.append("jobTitle", form.jobTitle.trim());
      for (const f of uploadFiles) fd.append("file", f);

      const res = await fetch("/api/fcg-recommend/upload", {
        method: "POST",
        credentials: "same-origin",
        body: fd,
      });
      const j = await res.json().catch(() => null);
      if (!res.ok || !j?.ok) {
        throw new Error(j?.message || j?.error || `HTTP ${res.status}`);
      }
      router.push(`/fcg-recommend/${j.reportId}`);
    } catch (e: any) {
      setError(e.message || "上传失败");
      setLoading(false);
    }
  }

  return (
    <div className="ai-page fcgn-page" >
      <PageHeader
        breadcrumb={
          <Link href="/fcg-recommend" className="ai-link">
            返回报告列表
          </Link>
        }
        title="新建推荐报告"
        description="AI 自动生成（ATS 标准 7 段结构，约 60-120 秒），或直接上传做好的推荐报告附件"
      />

      <Tabs
        className="fcgn-mode-tabs"
        active={mode}
        items={[
          { key: "ai", label: "AI 自动生成" },
          { key: "upload", label: "上传已有推荐报告" },
        ]}
        render={(item) => (
          <button
            type="button"
            className="fcgn-mode-tab"
            onClick={() => {
              setMode(item.key as "ai" | "upload");
              setError(null);
            }}
          >
            {item.label}
          </button>
        )}
      />

      <form onSubmit={mode === "ai" ? handleSubmit : handleUploadSubmit}>
        <Card>
          <CardBody>
            <div className="ai-stack ai-stack--tight">
              {/* 客户 + 岗位 */}
              <div className="ai-grid ai-grid--2">
                <Input
                  label={mode === "ai" ? "客户名 *" : "客户名（可选）"}
                  placeholder="字节跳动 / 蚂蚁集团 / 通用客户"
                  value={form.clientName}
                  onChange={(e) => setForm({ ...form, clientName: e.target.value })}
                />
                <Input
                  label={mode === "ai" ? "推荐岗位 *" : "推荐岗位（可选）"}
                  placeholder="高级后端工程师"
                  value={form.jobTitle}
                  onChange={(e) => setForm({ ...form, jobTitle: e.target.value })}
                />
              </div>

              {/* 候选人 + 项目 */}
              <div className="ai-grid ai-grid--2">
                <Select
                  label="候选人 *"
                  value={form.candidateId}
                  onChange={(e) => handleSelectCandidate(e.target.value)}
                  disabled={loadingList}
                  options={[
                    { value: "", label: loadingList ? "加载中..." : "选择候选人" },
                    ...candidates.map((c) => ({
                      value: c.id,
                      label: `${c.name}${c.currentCompany ? ` · ${c.currentCompany}` : ""}${c.currentPosition ? ` · ${c.currentPosition}` : ""}`,
                    })),
                  ]}
                />
                <Select
                  label="关联项目 (可选, 用于计算匹配度)"
                  value={form.projectId}
                  onChange={(e) => handleSelectProject(e.target.value)}
                  disabled={loadingList}
                  options={[
                    { value: "", label: "不关联项目 (走通用推荐)" },
                    ...projects.map((p) => ({ value: p.id, label: p.title })),
                  ]}
                />
              </div>

              {mode === "ai" ? (
                <>
                  {/* 简历文本 */}
                  <div>
                    <div className="ai-row ai-row--between fcgn-resume-head" >
                      <span className="fcgn-field-label">
                        简历文本 <span className="fcgn-required">*</span> (≤ 10000 字符)
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setForm({ ...form, rawResumeText: SAMPLE_RESUME })}
                      >
                        用示例
                      </Button>
                    </div>
                    <textarea
                      className="ds-field__control fcgn-resume-input"
                      value={form.rawResumeText}
                      onChange={(e) => setForm({ ...form, rawResumeText: e.target.value })}
                      rows={10}
                      placeholder="候选人简历全文 (选候选人会自动填, 也可手动粘贴)"

                    />
                    <div className="ai-sub fcgn-counter" >
                      {form.rawResumeText.length} / 10000
                    </div>
                  </div>

                  {/* 项目背景 (可选) */}
                  <div>
                    <div className="fcgn-label-block">
                      补充说明 (可选 · 关联项目会自动带入该项目的职位分析与 JD, 无需手填)
                    </div>
                    <textarea
                      className="ds-field__control fcgn-context-input"
                      value={form.projectContext}
                      onChange={(e) => setForm({ ...form, projectContext: e.target.value })}
                      rows={3}
                      placeholder="只在需要额外补充时填写, 例如: 客户偏好 / 本次推荐的特别说明"

                    />
                  </div>
                </>
              ) : (
                <>
                  {/* 上传已做好的推荐报告 (PDF / Word / 图片等) */}
                  <div>
                    <div className="fcgn-label-block">
                      推荐报告附件 <span className="fcgn-required">*</span> (PDF / Word / 图片等，单个 ≤ 20MB，最多 {MAX_UPLOAD_FILES} 个)
                    </div>
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      aria-label="选择推荐报告附件文件"
                      accept=".pdf,.doc,.docx,.md,.txt,.png,.jpg,.jpeg"
                      className="uim-rau-hidden"
                      onChange={(e) => {
                        handlePickFiles(e.target.files);
                        e.target.value = "";
                      }}
                    />
                    <div className="fcgn-upload-row">
                      <Button
                        type="button"
                        variant="default"
                        size="md"
                        onClick={() => fileInputRef.current?.click()}
                      >
                        {uploadFiles.length > 0 ? "继续添加文件" : "选择报告文件"}
                      </Button>
                      <span className="ai-sub">不调 AI；上传后直接进入报告列表，可登记推荐 / 审核 / 录客户反馈</span>
                    </div>
                    {uploadFiles.length > 0 ? (
                      <ul className="fcgn-file-list">
                        {uploadFiles.map((f, i) => (
                          <li key={`${f.name}-${f.size}-${f.lastModified}`} className="fcgn-file-item">
                            <span className="fcgn-file-name" title={f.name}>
                              {f.name}
                            </span>
                            <span className="ai-sub">{formatBytes(f.size)}</span>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => handleRemoveFile(i)}
                            >
                              移除
                            </Button>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                </>
              )}

              {error && (
                <Banner tone="danger" title={mode === "ai" ? "生成失败" : "上传失败"}>
                  {error}
                </Banner>
              )}

              <div className="ai-row fcgn-actions" >
                <Link href="/fcg-recommend" className="ds-btn ds-btn--default ds-btn--md">
                  取消
                </Link>
                <Button type="submit" variant="primary" disabled={loading}>
                  {loading
                    ? mode === "ai"
                      ? "AI 生成中 (60-120s)..."
                      : "上传中..."
                    : mode === "ai"
                      ? "生成报告"
                      : "上传并创建报告"}
                </Button>
              </div>
            </div>
          </CardBody>
        </Card>
      </form>
    </div>
  );
}
