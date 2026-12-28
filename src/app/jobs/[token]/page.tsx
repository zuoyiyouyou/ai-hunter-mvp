// AI Hunter · T3.4 朋友圈招聘分享链接 (D1 #12)
// 候选人公开页 — 扫码/点链接 → 看脱敏 JD → 一键投递
//
// 路径: /jobs/[token]
// 无鉴权 (候选人无需登录)
// 设计: 独立居中单卡片 + 手机友好, 不依赖 AppShell 侧栏

"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { Input, Button } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";

interface JobData {
  title: string;
  salaryRange: string;
  jdBody: string;
  region: string | null;
  companyDisplay: string;
  expiresAt: string | null;
}

interface JobResponse {
  ok: boolean;
  job?: JobData;
  hideCompany?: boolean;
  hideAddress?: boolean;
  error?: string;
  message?: string;
}

export default function JobSharePage() {
  const params = useParams();
  const token = (params?.token as string) || "";

  const [job, setJob] = useState<JobData | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const [applied, setApplied] = useState(false);
  const [form, setForm] = useState({
    candidateName: "",
    candidatePhone: "",
    candidateEmail: "",
    resumeText: "",
    message: "",
  });

  useEffect(() => {
    if (!token) return;
    fetch(`/api/jobs/${token}`)
      .then((r) => r.json())
      .then((data: JobResponse) => {
        if (data.ok && data.job) {
          setJob(data.job);
        } else {
          setErrorMsg(data.message || data.error || "加载失败");
        }
      })
      .catch((e) => setErrorMsg("网络错误: " + String(e)))
      .finally(() => setLoading(false));
  }, [token]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.candidateName.trim()) {
      alert("请填写姓名");
      return;
    }
    setApplying(true);
    try {
      const response = await fetch(`/api/jobs/${token}/apply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const data = await response.json();
      if (data.ok) {
        setApplied(true);
      } else {
        alert("投递失败: " + (data.message || data.error || "未知错误"));
      }
    } catch (e: any) {
      alert("网络错误: " + (e?.message || String(e)));
    } finally {
      setApplying(false);
    }
  };

  // ===== 渲染 =====

  if (loading) {
    return (
      <div className="ai-job">
        <p className="ai-muted jobs-loading" >加载中...</p>
      </div>
    );
  }

  if (errorMsg || !job) {
    return (
      <div className="ai-job__err">
        <h1 className="ai-job__errtitle">链接不可用</h1>
        <p className="ai-muted">{errorMsg || "未知错误"}</p>
      </div>
    );
  }

  if (applied) {
    return (
      <div className="ai-job__state">
        <div className="ai-job__icon">
          <Icon name="check-circle" size={48} />
        </div>
        <h1 className="ai-job__statetitle">投递成功</h1>
        <p className="ai-job__statetext">顾问会尽快与您联系，请保持手机畅通。</p>
      </div>
    );
  }

  return (
    <div className="ai-job">
      <div className="ai-job__card">
        {/* 公司品牌条: 对外公开投递页统一展示「左宜右有」 */}
        <div className="ai-job__brand">
          <span className="ai-job__brandmark" aria-hidden="true">
            <svg viewBox="0 0 64 64" width="16" height="16" focusable="false">
              <path d="M11 13 L32 32 L11 51 Z" fill="currentColor" />
              <path d="M53 13 L32 32 L53 51 Z" fill="none" stroke="currentColor" strokeWidth={8} strokeLinejoin="round" />
            </svg>
          </span>
          <span className="ai-job__brandname">左宜右有</span>
          <span className="ai-job__brandsub">AI Hunter · 智能猎头系统</span>
        </div>

        <header className="ai-job__hd">
          <h1 className="ai-job__title">{job.title}</h1>
          <div className="ai-job__facts">
            <span className="ai-job__fact">
              <Icon name="pin" size={16} />
              {job.region || "地点"} <span className="ai-cell-sub">(大致位置)</span>
            </span>
            <span className="ai-job__fact">
              <Icon name="money" size={16} />
              {job.salaryRange}
            </span>
            <span className="ai-job__fact">
              <Icon name="building" size={16} />
              {job.companyDisplay}
            </span>
          </div>
        </header>

        <main className="ai-job__body">
          <pre className="ai-job__jd">{job.jdBody}</pre>
        </main>

        <form className="ai-job__form" onSubmit={handleSubmit}>
          <h2 className="ai-job__formtitle">一键投递简历</h2>

          <div className="ai-stack ai-stack--tight">
            <Input
              label="姓名 *"
              required
              placeholder="您的姓名"
              value={form.candidateName}
              onChange={(e) => setForm({ ...form, candidateName: e.target.value })}
            />

            <Input
              label="手机"
              type="tel"
              placeholder="便于顾问联系您"
              value={form.candidatePhone}
              onChange={(e) => setForm({ ...form, candidatePhone: e.target.value })}
            />

            <Input
              label="邮箱"
              type="email"
              placeholder="您的邮箱"
              value={form.candidateEmail}
              onChange={(e) => setForm({ ...form, candidateEmail: e.target.value })}
            />

            <div>
              <div className="jobs-field-label">
                简历内容 (可选,可直接粘文本)
              </div>
              <textarea
                className="ds-field__control jobs-textarea"
                placeholder="粘您的简历文本,顾问会优先处理有简历的候选人"
                value={form.resumeText}
                onChange={(e) => setForm({ ...form, resumeText: e.target.value })}
                rows={8}
                
              />
            </div>

            <div>
              <div className="jobs-field-label">
                附言 (可选)
              </div>
              <textarea
                className="ds-field__control jobs-textarea"
                placeholder="想跟顾问说的话,例如期望到岗时间"
                value={form.message}
                onChange={(e) => setForm({ ...form, message: e.target.value })}
                rows={2}
                
              />
            </div>

            <Button type="submit" variant="primary" fullWidth disabled={applying}>
              {applying ? "投递中..." : "投递简历"}
            </Button>

            <p className="ai-job__note">我们会严格保密您的个人信息,仅用于本次招聘</p>
          </div>
        </form>
      </div>
    </div>
  );
}
