// AI Hunter · 推荐报告打印 / 存 PDF 页
//
// 路径: /fcg-recommend/[id]/print
// 鉴权与详情页一致: 未登录 redirect("/login"), 报告不存在 notFound()。
// 排版: 复用详情页的 ai-report / Card / DescList / DataTable 等既有样式, 不新增 CSS 文件。
// 打印: 客户端按钮触发 window.print(), @media print 隐藏侧栏与顶栏, 只留报告正文。

import Link from "next/link";
import { cookies } from "next/headers";
import { redirect, notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import {
  parseSections,
  RECOMMENDATION_LABELS,
  type FcgRecommendation,
} from "@/lib/fcg-recommend";
import { parseJsonLoose } from "@/lib/json-safe";
import {
  Card,
  CardBody,
  CardHeader,
  DataTable,
  DescList,
  Tag,
} from "@/components/ds";
import { PrintTrigger } from "@/components/PrintTrigger";

export const dynamic = "force-dynamic";

const REC_TAG_TONE: Record<FcgRecommendation, "ok" | "info" | "warn" | "danger"> = {
  strong_recommend: "ok",
  recommend: "info",
  cautious: "warn",
  not_recommend: "danger",
};

const PRINT_STYLE = `
@media print {
  .h-sidebar,
  .h-topbar,
  .h-drawer-backdrop,
  .h-hamburger,
  .h-skip-link { display: none !important; }
  .h-app { display: block !important; }
  .h-main { min-height: 0 !important; }
  .h-page { padding: 0 !important; }
  .no-print { display: none !important; }
  .ai-report { max-width: none !important; padding: 0 !important; }
  .ai-print-card { break-inside: avoid; }
  .fcgp-brand { break-after: avoid; }
  .fcgp-brand-logo {
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
}
`;

export default async function FcgReportPrintPage(props: {
  params: Promise<{ id: string }>;
}) {
  const params = await props.params;
  let me;
  try {
    me = await getSessionFromCookiesAsync();
  } catch {
    redirect("/login");
  }
  if (!me) redirect("/login");

  const report = await (prisma as any).fcgRecommendReport.findUnique({
    where: { id: params.id },
    include: {
      candidate: { select: { id: true, name: true, currentCompany: true } },
      project: { select: { id: true, title: true } },
    },
  });

  if (!report) notFound();

  // 2026-12-29: 手动上传的已有推荐报告没有 7 段结构, 打印页改为提示回详情页下载附件
  if (report.source === "manual") {
    return (
      <div className="ai-report">
        <style>{PRINT_STYLE}</style>
        <div className="ai-stack">
          <Card>
            <CardHeader title={report.title} />
            <CardBody>
              <div className="fcgp-para">
                本报告为手动上传的已有推荐报告附件，没有 AI 生成的 7 段结构；请回报告详情页下载查看附件原文。
              </div>
              <div className="ai-foot">
                <Link href={`/fcg-recommend/${report.id}`} className="ai-link">
                  返回报告详情
                </Link>
              </div>
            </CardBody>
          </Card>
        </div>
      </div>
    );
  }

  const sections = parseSections(report.sections);
  if (!sections) {
    return (
      <div className="ai-report">
        <Card>
          <CardBody>
            <div>报告数据损坏, 无法解析报告内容。请返回详情页重新生成一份报告。</div>
          </CardBody>
        </Card>
      </div>
    );
  }

  const rec = sections.aiRecommendation;
  const overallScore = report.overallScore ?? rec.overallScore;
  const matchScore = report.matchScore ?? rec.matchScore;
  const confidence = report.confidence ?? rec.confidence;
  const strengths = report.strengths ? parseJsonLoose(report.strengths) : rec.strengths;
  const concerns = report.concerns ? parseJsonLoose(report.concerns) : rec.concerns;
  const recKey = (report.recommendation || rec.recommendation) as FcgRecommendation;

  return (
    <div className="ai-report">
      <style>{PRINT_STYLE}</style>

      <div
        className="no-print fcgp-toolbar"
        
      >
        <Link href={`/fcg-recommend/${report.id}`} className="ai-link">
          返回报告详情
        </Link>
        <PrintTrigger />
      </div>

      <div className="ai-stack">
        <header className="fcgp-head"
        >
          <div className="fcgp-brand">
            <span className="fcgp-brand-logo" aria-hidden="true">
              <svg viewBox="0 0 64 64" width="12" height="12" focusable="false" className="fcgp-brand-svg">
                <path d="M11 13 L32 32 L11 51 Z" fill="currentColor" />
                <path d="M53 13 L32 32 L53 51 Z" fill="none" stroke="currentColor" strokeWidth={8} strokeLinejoin="round" />
              </svg>
            </span>
            <span className="fcgp-brand-name">左宜右有</span>
            <span className="fcgp-brand-sub">AI Hunter · 智能猎头系统</span>
          </div>

          <div className="fcgp-title-row"
          >
            <h1 className="fcgp-title"
            >
              {report.title}
            </h1>
            <Tag tone={REC_TAG_TONE[recKey] || "neutral"}>
              {RECOMMENDATION_LABELS[recKey] || report.recommendation}
            </Tag>
          </div>

          <div className="ai-report__meta fcgp-meta" >
            <span>
              客户 <b>{report.clientName}</b>
            </span>
            <span>
              岗位 <b>{report.jobTitle}</b>
            </span>
            {report.candidate && (
              <span>
                候选人 <b>{report.candidate.name}</b>
                {report.candidate.currentCompany
                  ? ` (${report.candidate.currentCompany})`
                  : ""}
              </span>
            )}
            {report.project && (
              <span>
                项目 <b>{report.project.title}</b>
              </span>
            )}
          </div>

          <div className="ai-report__meta fcgp-meta fcgp-meta--tight" >
            <span>
              综合评分 <b>{overallScore ?? "—"}</b> / 100
            </span>
            <span>
              匹配度 <b>{matchScore ?? "—"}</b> / 100
            </span>
            <span>
              AI 置信度{" "}
              <b>{confidence ? `${Math.round(confidence * 100)}%` : "—"}</b>
            </span>
            <span>
              生成时间{" "}
              <b>
                {new Date(report.createdAt).toLocaleString("zh-CN", {
                  hour12: false,
                })}
              </b>
            </span>
          </div>
        </header>

        {/* 一、基本信息 */}
        <Card className="ai-print-card">
          <CardHeader title="一、基本信息" />
          <CardBody>
            <DescList
              columns={3}
              items={[
                { label: "姓名", value: sections.basicInfo.name },
                { label: "性别", value: sections.basicInfo.gender || "—" },
                { label: "年龄", value: sections.basicInfo.age ?? "—" },
                { label: "最高学历", value: sections.basicInfo.education || "—" },
                { label: "工作年限", value: sections.basicInfo.workYears ?? "—" },
                { label: "专业", value: sections.basicInfo.major || "—" },
                { label: "毕业院校", value: sections.basicInfo.school || "—" },
                { label: "目前所在地", value: sections.basicInfo.location || "—" },
              ]}
            />
          </CardBody>
        </Card>

        {/* 二、自我评价 */}
        <Card className="ai-print-card">
          <CardHeader title="二、自我评价" />
          <CardBody>
            <div className="fcgp-para">
              {sections.selfEvaluation || "—"}
            </div>
          </CardBody>
        </Card>

        {/* 三、教育背景 */}
        <Card className="ai-print-card">
          <CardHeader title="三、教育背景" />
          <CardBody>
            {sections.education.length === 0 ? (
              <div className="ai-cell-muted">—</div>
            ) : (
              <DataTable
                flush
                minWidth={640}
                head={
                  <>
                    <th>时间</th>
                    <th>学校</th>
                    <th>专业</th>
                    <th>学位</th>
                  </>
                }
              >
                {sections.education.map((e, i) => (
                  <tr key={i}>
                    <td data-label="时间">{e.period}</td>
                    <td data-label="学校">
                      <span className="ai-cell-title">{e.school}</span>
                    </td>
                    <td data-label="专业">{e.major}</td>
                    <td data-label="学位">
                      <Tag tone="accent" size="sm">
                        {e.degree}
                      </Tag>
                    </td>
                  </tr>
                ))}
              </DataTable>
            )}
          </CardBody>
        </Card>

        {/* 四、薪资状况 */}
        <Card className="ai-print-card">
          <CardHeader title="四、薪资状况" />
          <CardBody>
            <DescList
              columns={2}
              items={[
                { label: "目前薪资", value: sections.salary?.current || "—" },
                { label: "期望薪资", value: sections.salary?.expected || "—" },
              ]}
            />
          </CardBody>
        </Card>

        {/* 五、工作经历 */}
        <Card className="ai-print-card">
          <CardHeader title={`五、工作经历 (${sections.workExperience.length} 段)`} />
          <CardBody>
            {sections.workExperience.length === 0 ? (
              <div className="ai-cell-muted">—</div>
            ) : (
              sections.workExperience.map((w, i) => (
                <div key={i} className="ai-exp">
                  <div className="ai-exp__head">
                    <span className="ai-exp__name">{w.company}</span>
                    <span className="ai-exp__sub">· {w.position}</span>
                    <span className="ai-exp__sub">({w.period})</span>
                  </div>
                  {(w.reportTo || w.subordinates) && (
                    <div className="ai-exp__sub fcgp-exp-gap" >
                      {w.reportTo && <span>汇报: {w.reportTo}</span>}
                      {w.reportTo && w.subordinates && <span> · </span>}
                      {w.subordinates && <span>下属: {w.subordinates}</span>}
                    </div>
                  )}
                  {w.responsibilities?.length > 0 && (
                    <div className="fcgp-exp-gap">
                      <div className="ai-exp__label">主要职责</div>
                      <ul className="ai-list-pad">
                        {w.responsibilities.map((r, j) => (
                          <li key={j}>{r}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {w.achievements?.length > 0 && (
                    <div className="fcgp-exp-gap">
                      <div className="ai-exp__label">核心业绩</div>
                      <ul className="ai-list-pad">
                        {w.achievements.map((a, j) => (
                          <li key={j}>{a}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {w.reason && <div className="ai-exp__sub">离职原因: {w.reason}</div>}
                </div>
              ))
            )}
          </CardBody>
        </Card>

        {/* 六、主要项目 */}
        {sections.projects.length > 0 && (
          <Card className="ai-print-card">
            <CardHeader title={`六、主要项目 (${sections.projects.length} 个)`} />
            <CardBody>
              {sections.projects.map((p, i) => (
                <div key={i} className="ai-exp">
                  <div className="ai-exp__head">
                    <span className="ai-exp__name">{p.name}</span>
                    <span className="ai-exp__sub">({p.period})</span>
                    <Tag tone="accent" size="sm">
                      {p.role}
                    </Tag>
                  </div>
                  <div className="fcgp-proj-desc">{p.description}</div>
                </div>
              ))}
            </CardBody>
          </Card>
        )}

        {/* 七、AI 推荐评估 */}
        <Card className="ai-print-card">
          <CardHeader title="七、AI 推荐评估" />
          <CardBody>
            <div className="ai-eval fcgp-eval" >
              <div className="ai-eval__box">
                <div className="ai-eval__title">优势</div>
                <ul className="ai-eval__list">
                  {(strengths || rec.strengths || []).map((s: string, i: number) => (
                    <li key={i}>{s}</li>
                  ))}
                </ul>
              </div>
              <div className="ai-eval__box ai-eval__box--warn">
                <div className="ai-eval__title">顾虑</div>
                <ul className="ai-eval__list">
                  {(concerns || rec.concerns || []).map((c: string, i: number) => (
                    <li key={i}>{c}</li>
                  ))}
                </ul>
              </div>
            </div>
            <div>
              <div
                className="ai-exp__label fcgp-key-label"
                
              >
                关键观察
              </div>
              <ul className="ai-list-pad">
                {(rec.keyPoints || []).map((k: string, i: number) => (
                  <li key={i}>{k}</li>
                ))}
              </ul>
            </div>
          </CardBody>
        </Card>

        <div className="ai-foot">
          报告编号: <span className="ai-code">{report.id}</span>
        </div>
      </div>
    </div>
  );
}
