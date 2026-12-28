// AI Hunter · P1-2 AI 推荐报告 新建页
//
// 路径: /fcg-recommend/new
// 实战: client component, 调 /api/fcg-recommend POST
// 设计: 设计系统 v2 —— PageHeader + Card + Input/Select/Button

"use client";

import { useState, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { PageHeader, Card, CardBody, Input, Select, Button, Banner } from "@/components/ds";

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

  return (
    <div className="ai-page fcgn-page" >
      <PageHeader
        breadcrumb={
          <Link href="/fcg-recommend" className="ai-link">
            返回报告列表
          </Link>
        }
        title="新建 AI 推荐报告"
        description="按 ATS 标准 7 段结构生成, 约 60-120 秒"
      />

      <form onSubmit={handleSubmit}>
        <Card>
          <CardBody>
            <div className="ai-stack ai-stack--tight">
              {/* 客户 + 岗位 */}
              <div className="ai-grid ai-grid--2">
                <Input
                  label="客户名 *"
                  placeholder="字节跳动 / 蚂蚁集团 / 通用客户"
                  value={form.clientName}
                  onChange={(e) => setForm({ ...form, clientName: e.target.value })}
                />
                <Input
                  label="推荐岗位 *"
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

              {error && (
                <Banner tone="danger" title="生成失败">
                  {error}
                </Banner>
              )}

              <div className="ai-row fcgn-actions" >
                <Link href="/fcg-recommend" className="ds-btn ds-btn--default ds-btn--md">
                  取消
                </Link>
                <Button type="submit" variant="primary" disabled={loading}>
                  {loading ? "AI 生成中 (60-120s)..." : "生成报告"}
                </Button>
              </div>
            </div>
          </CardBody>
        </Card>
      </form>
    </div>
  );
}
