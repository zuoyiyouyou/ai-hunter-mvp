// AI Hunter · M4 阶段一: 项目级寻源页 (2026-08-04 维护者拍板)
//
// 路径: /projects/[id]/source
//
// 功能:
//   1. 显示项目 JD + 项目信息
//   2. 上传候选人 JSON (粘贴 / 拖文件) → 1 按钮触发 /api/agent/source
//   3. 实时轮询 /api/agent/source/[jobId] 显示进度
//   4. 显示处理结果 (新入库 N / 重复 N / 跳过 N / 失败 N)
//   5. 复制 wrapper script 命令 (mac 端老板用)
"use client";

import { useState, useEffect, useRef } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";

import { Banner, Button, Card, CardBody, CardHeader, Field, PageHeader, StatTile } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";

interface Project {
  id: string;
  title: string;
  clientName: string | null;
  status: string;
  stage: string;
  jdText: string | null;
  priority: string;
}

interface Job {
  jobId: string;
  projectId: string;
  platform: string;
  status: "pending" | "running" | "done" | "failed";
  total: number;
  processed: number;
  imported: number;
  duplicates: number;
  skipped: number;
  failed: number;
  currentName?: string;
  result?: any;
  error?: string;
}

// 项目阶段展示名 (未知值原样显示)
const STAGE_LABEL: Record<string, string> = {
  sourcing: "寻源中",
  contacted: "已沟通",
  interviewing: "面试中",
  offered: "已 Offer",
  placed: "已入职",
  closed: "已结束",
};

const PLATFORM_LABEL: Record<string, string> = {
  manual: "手动 / 其他",
  boss: "Boss 直聘",
  liepin: "猎聘",
};

export default function ProjectSourcePage() {
  const params = useParams();
  const projectId = params?.id as string;

  const [project, setProject] = useState<Project | null>(null);
  const [candidatesJson, setCandidatesJson] = useState<string>("");
  const [platform, setPlatform] = useState<"boss" | "liepin" | "manual">("manual");
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const pollRef = useRef<NodeJS.Timeout | null>(null);

  // 加载项目
  useEffect(() => {
    if (!projectId) return;
    fetch(`/api/projects/${projectId}`)
      .then((r) => r.json())
      .then((d) => {
        if (d.ok && d.project) {
          setProject(d.project);
        } else {
          setError("项目不存在");
        }
      })
      .catch(() => setError("项目加载失败"))
      .finally(() => setLoading(false));
  }, [projectId]);

  // 轮询 job
  useEffect(() => {
    if (!job || job.status === "done" || job.status === "failed") {
      if (pollRef.current) clearInterval(pollRef.current);
      return;
    }
    pollRef.current = setInterval(() => {
      fetch(`/api/agent/source/${job.jobId}`, { cache: "no-store" })
        .then((r) => r.json())
        .then((d) => {
          if (d.ok && d.job) setJob(d.job);
        })
        .catch(() => {});
    }, 2000);
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [job?.jobId, job?.status]);

  // 触发寻源
  const handleSubmit = async () => {
    setError("");
    let candidates: any[];
    try {
      const parsed = JSON.parse(candidatesJson);
      candidates = Array.isArray(parsed) ? parsed : parsed.candidates;
      if (!Array.isArray(candidates) || candidates.length === 0) {
        setError("JSON 必须是数组或 { candidates: [...] }");
        return;
      }
    } catch (e: any) {
      setError(`JSON 解析失败: ${e.message}`);
      return;
    }

    try {
      const r = await fetch("/api/agent/source", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          platform,
          candidates,
        }),
      });
      const data = await r.json();
      if (data.ok && data.jobId) {
        setJob({
          jobId: data.jobId,
          projectId,
          platform: data.platform,
          status: "running",
          total: data.total,
          processed: 0,
          imported: 0,
          duplicates: 0,
          skipped: 0,
          failed: 0,
        });
      } else {
        setError(data.message || data.error || "提交失败");
      }
    } catch (e: any) {
      setError(`提交失败: ${e.message}`);
    }
  };

  // 文件上传
  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const text = ev.target?.result as string;
      setCandidatesJson(text);
      // 自动检测 platform
      if (text.includes('"liepin"') || text.includes("liepin-cli")) {
        setPlatform("liepin");
      } else if (text.includes('"boss"') || text.includes("boss-cli")) {
        setPlatform("boss");
      } else {
        setPlatform("manual");
      }
    };
    reader.readAsText(file);
  };

  // 示例 JSON
  const sampleJson = JSON.stringify([
    {
      platformId: "manual_demo_1",
      platform: "manual",
      name: "张三",
      currentPosition: "高级后端工程师",
      currentCompany: "美团",
      totalWorkYears: 8,
      education: "本科",
      expectedSalary: "40-60K·15薪",
      city: "北京",
      skills: "Go, Kubernetes, MySQL, Redis",
    },
    {
      platformId: "manual_demo_2",
      platform: "manual",
      name: "李四",
      currentPosition: "后端架构师",
      currentCompany: "字节跳动",
      totalWorkYears: 10,
      education: "硕士",
      expectedSalary: "50-80K·16薪",
      city: "上海",
      skills: "Java, Spring Cloud, Kafka",
    },
  ], null, 2);

  const loadSample = () => {
    setCandidatesJson(sampleJson);
    setPlatform("manual");
  };

  if (loading) {
    return <div className="pg-page pg-loading">加载中...</div>;
  }

  if (!project) {
    return (
      <div className="pg-page">
        <Card>
          <CardBody>
            <div className="pg-map__deny">
              <h2>项目不存在</h2>
              <p className="pg-muted">{error}</p>
              <Link href="/agent/source" className="pg-btn-link pg-btn-link--ghost pg-mt-3">
                返回 AI 寻源
              </Link>
            </div>
          </CardBody>
        </Card>
      </div>
    );
  }

  return (
    <div className="pg-page">
      {/* Header */}
      <PageHeader
        breadcrumb={
          <Link href={`/advisor/projects/${projectId}`} className="pg-back-link">
            <Icon name="chevron-down" size={12} className="pg-icon-rotate" />
            返回 {project.title}
          </Link>
        }
        title="AI 寻源"
        description={
          <>
            <p className="pg-muted">
              {project.title} {project.clientName ? `· ${project.clientName}` : ""} · 阶段 {STAGE_LABEL[project.stage] || project.stage}
            </p>
            {project.jdText && (
              <details className="pg-mt-3">
                <summary className="pg-muted pg-jd-summary">查看 JD</summary>
                <pre className="pg-code pg-mt-2">{project.jdText}</pre>
              </details>
            )}
          </>
        }
      />

      {/* 输入区 */}
      {!job && (
        <Card className="pg-mb-4">
          <CardHeader title="上传候选人列表" />
          <CardBody>
            <div className="pg-row pg-mb-3">
              <Field label="平台">
                <select
                  className="ds-field__control pg-field-narrow"
                  value={platform}
                  onChange={(e) => setPlatform(e.target.value as any)}
                >
                  <option value="manual">手动 / 其他</option>
                  <option value="boss">Boss 直聘</option>
                  <option value="liepin">猎聘</option>
                </select>
              </Field>
              <div className="pg-filter__field">
                <label className="pg-field-label">选择文件</label>
                <input
                  type="file"
                  accept=".json,application/json"
                  onChange={handleFileUpload}
                />
              </div>
              <Button variant="default" size="sm" onClick={loadSample}>
                载入示例
              </Button>
            </div>

            <Field label="候选人 JSON">
              <textarea
                className="ds-field__control pg-src__json"
                value={candidatesJson}
                onChange={(e) => setCandidatesJson(e.target.value)}
                placeholder={`粘贴候选人 JSON 数组,例如:\n${sampleJson.slice(0, 200)}...`}
              />
            </Field>

            {error && (
              <Banner tone="danger" icon={<Icon name="x-circle" size={16} />} className="pg-mb-4">
                {error}
              </Banner>
            )}

            <div className="pg-row">
              <Button
                variant="primary"
                onClick={handleSubmit}
                disabled={!candidatesJson.trim()}
              >
                启动 AI 寻源
              </Button>
              <span className="pg-muted">
                单次最多 50 个候选人, 逐个处理约 25 秒
              </span>
            </div>
          </CardBody>
        </Card>
      )}

      {/* 进度区 */}
      {job && (
        <Card className="pg-mb-4">
          <CardHeader
            title="寻源进度"
            description={
              job.status === "done" ? "完成" : job.status === "failed" ? "失败" : "进行中"
            }
          />
          <CardBody>
            {/* 进度条 */}
            <div className="pg-mb-4">
              <div className="pg-src__progress">
                <div
                  className="pg-src__progress-bar"
                  style={{ width: `${job.total > 0 ? (job.processed / job.total) * 100 : 0}%` }}
                />
              </div>
              <div className="pg-row pg-row--between pg-mt-2">
                <span className="pg-muted">已处理 {job.processed} / {job.total}</span>
                {job.status === "running" && job.currentName && (
                  <span className="pg-muted">正在处理: <b>{job.currentName}</b></span>
                )}
              </div>
            </div>

            {/* 统计 */}
            <div className="pg-stat-row pg-mb-4">
              <StatTile label="新入库" value={job.imported} tone="ok" accent />
              <StatTile label="重复 (查重命中)" value={job.duplicates} />
              <StatTile label="跳过" value={job.skipped} />
              <StatTile label="失败" value={job.failed} tone="danger" />
            </div>

            {/* 完成结果 */}
            {job.status === "done" && job.result && (
              <div>
                <h3 className="pg-sec-title pg-mb-2">处理结果</h3>
                <div className="pg-src__items">
                  {job.result.items?.map((it: any, i: number) => (
                    <div key={i} className="pg-src__item">
                      <span>
                        {it.raw.name}
                        {it.skipped && <span className="pg-muted"> ({it.skipped})</span>}
                        {it.error && <span className="pg-danger-ink"> ({it.error.slice(0, 50)})</span>}
                      </span>
                      <span className="pg-muted">
                        {it.candidateId && (
                          <Link href={`/advisor/candidates/${it.candidateId}`} className="pg-map__inline-link">
                            查看
                          </Link>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
                <Button
                  variant="default"
                  className="pg-mt-3"
                  onClick={() => { setJob(null); setCandidatesJson(""); }}
                >
                  重新发起
                </Button>
              </div>
            )}
          </CardBody>
        </Card>
      )}

      {/* 命令行一键跑 */}
      <Card>
        <CardHeader title="命令行一键跑" description="复制下面命令在终端执行, 可自动触发 AI 寻源 (无需网页)" />
        <CardBody>
          <pre className="pg-code">
{`# Boss 寻源
PROJECT_ID=${projectId} ~/ai-hunter-mvp/scripts/boss-source.sh

# 猎聘寻源
PROJECT_ID=${projectId} ~/ai-hunter-mvp/scripts/liepin-source.sh

# 指定关键词 + 启用评估
PROJECT_ID=${projectId} ~/ai-hunter-mvp/scripts/boss-source.sh "美团 P7" --evaluate`}
          </pre>
        </CardBody>
      </Card>
    </div>
  );
}
