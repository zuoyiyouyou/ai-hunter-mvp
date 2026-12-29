// AI Hunter · P1-2 AI 推荐报告 详情页
//
// 路径: /fcg-recommend/[id]
// 实战: 7 段结构展示 + AI 评估 + 导出按钮
// 设计: 设计系统 v2 —— PageHeader + StatTile + Card/Section 分区 + DescList + Tag

import { parseJsonLoose } from "@/lib/json-safe";
import Link from "next/link";
import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { redirect, notFound } from "next/navigation";
import { parseSections, RECOMMENDATION_LABELS, type FcgRecommendation } from "@/lib/fcg-recommend";
import { PageHeader, Card, CardHeader, CardBody, StatTile, DataTable, Tag, DescList, Banner } from "@/components/ds";
import { ReportAttachmentUpload } from "@/components/ReportAttachmentUpload";
import { ReportExportBar } from "@/components/ReportExportBar";
import { ReportEditPanel } from "@/components/ReportEditPanel";
import { Icon } from "@/components/ui/Icon";
import { normalizeReviewStatus, reviewStatusLabel, reviewStatusTone } from "@/lib/review-shared";
import { canReviewRecommendation } from "@/lib/review";
import { ReportNextActions } from "@/components/ReportNextActions";
import { RecommendationReview } from "@/app/recommendations/RecommendationReview";
import { RecommendationFeedback } from "@/app/recommendations/RecommendationFeedback";
import { reportHrefPath, isActiveRecommendationStatus } from "@/lib/report-recommendation-link";

export const dynamic = "force-dynamic";

// 推荐结论 → 设计系统语义色 (浅底 + 深字)
const REC_TAG_TONE: Record<FcgRecommendation, "ok" | "info" | "warn" | "danger"> = {
  strong_recommend: "ok",
  recommend: "info",
  cautious: "warn",
  not_recommend: "danger",
};

// 客户反馈结果 / 拒绝原因 → 中文标签 (与推荐汇总页同一口径)
const FEEDBACK_RESULT_LABEL: Record<string, string> = {
  read: "已读",
  interview: "约面",
  rejected: "已拒绝",
};
const REJECT_REASON_LABEL: Record<string, string> = {
  salary: "薪资不符",
  experience: "经验不足",
  stability: "稳定性差",
  culture: "文化匹配",
  other: "其他",
};

// 简历脱敏档位 → 中文标签
const REDACT_LEVEL_LABEL: Record<string, string> = {
  light: "轻度脱敏",
  standard: "标准脱敏",
  strict: "严格脱敏",
};

function scoreTone(n: number): "ok" | "warn" | "danger" {
  return n >= 80 ? "ok" : n >= 60 ? "warn" : "danger";
}

function probTone(p: number): "ok" | "info" | "warn" | "danger" {
  return p >= 0.7 ? "ok" : p >= 0.4 ? "info" : p >= 0.2 ? "warn" : "danger";
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

export default async function FcgReportDetailPage(props: { params: Promise<{ id: string }> }) {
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
      candidate: { select: { id: true, name: true, currentCompany: true, currentPosition: true, currentLevel: true, location: true, totalWorkYears: true } },
      project: { select: { id: true, title: true, reviewStatus: true, ownerId: true, mainConsultantId: true } },
    },
  });

  if (!report) notFound();

  const projectReviewStatus = normalizeReviewStatus(report.project?.reviewStatus);

  // 2026-12-19: 找出这份报告对应的推荐记录 (登记推荐时 reportUrl 写的就是本页路径),
  // 有记录才谈得上审核 / 录反馈; reportUrl 为空的进行中记录按 同候选+同项目 回退。
  let linkedRec: any = null;
  if (report.projectId) {
    try {
      linkedRec = await prisma.recommendation.findFirst({
        where: {
          OR: [
            { reportUrl: reportHrefPath(report.id) },
            {
              projectId: report.projectId,
              candidateId: report.candidateId,
              reportUrl: null,
              status: { in: ["sent", "read"] },
            },
          ],
        },
        orderBy: { sentAt: "desc" },
        include: { feedbacks: { orderBy: { createdAt: "desc" }, take: 1 } },
      });
    } catch {
      linkedRec = null;
    }
  }

  // 拉候选人最近一次 resume_redact 沟通记录 (脱敏档位 + 字段数)
  let redactStatus: { level: string; fieldCount: number; at: string } | null = null;
  try {
    const latestRedact = await (prisma as any).communication.findFirst({
      where: { candidateId: report.candidateId, type: "resume_redact" },
      orderBy: { occurredAt: "desc" },
      select: { content: true, occurredAt: true },
    });
    if (latestRedact) {
      try {
        const parsed = JSON.parse(latestRedact.content);
        redactStatus = {
          level: parsed.level || "unknown",
          fieldCount: parsed.fieldCount || 0,
          at: parsed.at || latestRedact.occurredAt?.toISOString() || "",
        };
      } catch { /* content 不是 JSON, 跳过 */ }
    }
  } catch { /* 查 redact 失败不阻塞, 非阻塞 */ }

  // 审核 / 反馈: 有推荐记录才有按钮; 权限口径与推荐汇总页一致
  const linkedReviewStatus = linkedRec ? normalizeReviewStatus(linkedRec.reviewStatus) : null;
  const linkedCanReview = linkedRec
    ? await canReviewRecommendation(linkedRec, report.project ?? { id: report.projectId }, me.id)
    : false;
  const linkedCanResubmit = !!(
    linkedRec &&
    linkedReviewStatus === "rejected" &&
    linkedRec.sentById === me.id
  );
  const linkedLastFeedback = linkedRec?.feedbacks?.[0] ?? null;

  // 关联项目职位未通过审核时, 用 Banner 替代下一步动作, 禁止登记推荐/加入项目/约面试
  const projectReviewBanner =
    report.projectId && projectReviewStatus !== "approved" ? (
      <Banner
        tone={projectReviewStatus === "pending" ? "warn" : "danger"}
        icon={<Icon name="alert" size={16} />}
      >
        {projectReviewStatus === "pending"
          ? "关联项目职位待审核，审核通过后才能登记推荐、加入项目或约面试"
          : "关联项目职位已驳回，需项目创建者修改并重新提交审核通过后才能继续"}
      </Banner>
    ) : null;

  // 2026-12-14 (维护者): 「推荐报告做好后下一步动作的按钮没看到」。
  //   报告页原先只有「导出 md / 导出 txt」—— 报告看完就断了, 没有任何推进动作。
  //   这里把三条现成链路接上 (都不需要新端点):
  //     登记推荐 → POST /api/recommendations → 进「推荐汇总」并通知项目负责人
  //     约面试   → /interview/new?candidateId=&projectId=
  //     加入项目 → POST /api/projects/[id]/candidates
  //   无关联项目时 (通用推荐模式) 只保留「约面试」, 见组件内降级逻辑。
  //   关联项目职位待审核/已驳回时不渲染, 由上方 Banner 替代。
  const nextActionsNode =
    (!report.projectId || projectReviewStatus === "approved") ? (
      <ReportNextActions
        reportId={report.id}
        candidateId={report.candidateId}
        candidateName={report.candidate?.name ?? undefined}
        projectId={report.projectId ?? null}
        projectTitle={report.project?.title ?? null}
        initialRegistered={isActiveRecommendationStatus(linkedRec?.status)}
      />
    ) : null;

  // 2026-12-19 (维护者): 「推荐报告的审核, 以及反馈环节还是要加上按钮的」。
  //   原先报告页只有「登记推荐」, 审核 / 录反馈必须切到「推荐汇总」tab 才点得到;
  //   现在报告页直接挂上两个现成组件 (RecommendationReview / RecommendationFeedback),
  //   服务端先按 reportUrl 找回对应的推荐记录。
  const reviewNode = linkedRec ? (
    <Card>
      <CardHeader
        title="推荐审核与客户反馈"
        description="审核通过才计入推荐报告绩效 · 客户反馈会同步到推荐汇总"
      />
      <CardBody>
        <div className="fcg-review-row"
        >
          <div>
            <span className="ai-cell-sub">推荐审核 </span>
            <Tag tone={reviewStatusTone(linkedReviewStatus)}>
              {reviewStatusLabel(linkedReviewStatus)}
            </Tag>
          </div>
          <div>
            <span className="ai-cell-sub">客户反馈 </span>
            {linkedLastFeedback ? (
              <span className="ai-cell-title">
                {FEEDBACK_RESULT_LABEL[linkedLastFeedback.result] ?? linkedLastFeedback.result}
                {linkedLastFeedback.rejectReason
                  ? ` (${REJECT_REASON_LABEL[linkedLastFeedback.rejectReason] ?? linkedLastFeedback.rejectReason})`
                  : ""}
              </span>
            ) : (
              <span className="ai-cell-muted">尚未录入</span>
            )}
          </div>
          <div className="fcg-review-actions"
          >
            <RecommendationReview
              recommendationId={linkedRec.id}
              candidateName={report.candidate?.name ?? "候选人"}
              projectTitle={report.project?.title ?? ""}
              reviewStatus={linkedReviewStatus ?? "pending"}
              canReview={linkedCanReview}
              canResubmit={linkedCanResubmit}
              reviewNote={linkedRec.reviewNote ?? null}
            />
            <RecommendationFeedback
              recommendationId={linkedRec.id}
              candidateName={report.candidate?.name ?? "候选人"}
              projectTitle={report.project?.title ?? ""}
              status={linkedRec.status}
            />
          </div>
        </div>
        {linkedRec.reviewNote ? (
          <div className="ai-cell-sub fcg-review-note" >
            审核意见：{linkedRec.reviewNote}
          </div>
        ) : null}
      </CardBody>
    </Card>
  ) : report.projectId && projectReviewStatus === "approved" ? (
    <div className="ai-cell-sub">
      尚未登记推荐：点上方「登记推荐」后，这里会出现审核与录入客户反馈的按钮。
    </div>
  ) : null;

  // 2026-12-29: 手动上传的已有推荐报告 (source="manual") —— 不展示 AI 7 段 / 评分,
  //   展示上传的报告附件 (可直接下载), 并保留同样的「下一步 / 审核反馈」流程。
  if (report.source === "manual") {
    const attachments = await prisma.candidateAttachment.findMany({
      where: { reportId: report.id },
      orderBy: { uploadedAt: "desc" },
    });
    return (
      <div className="ai-report">
        <PageHeader
          breadcrumb={
            <Link href="/fcg-recommend" className="ai-link">
              返回报告列表
            </Link>
          }
          title={
            <span className="fcg-title-row">
              {report.title}
              <Tag tone="neutral">手动上传</Tag>
            </span>
          }
          description={
            <div className="ai-report__meta">
              {report.clientName ? (
                <span>
                  客户 <b>{report.clientName}</b>
                </span>
              ) : null}
              {report.jobTitle ? (
                <span>
                  岗位 <b>{report.jobTitle}</b>
                </span>
              ) : null}
              {report.candidate && (
                <span>
                  候选人{" "}
                  <b>
                    {report.candidate.name}
                    {report.candidate.currentCompany ? ` (${report.candidate.currentCompany})` : ""}
                  </b>
                </span>
              )}
              {report.project && (
                <span>
                  项目 <b>{report.project.title}</b>
                </span>
              )}
            </div>
          }
        />

        <div className="ai-stack">
          {projectReviewBanner}
          {nextActionsNode}
          {reviewNode}

          <Card>
            <CardHeader
              title={`报告附件 (${attachments.length})`}
              description="本报告为手动上传的已有推荐报告，点击文件名或「下载」查看原文"
            />
            <CardBody>
              {attachments.length === 0 ? (
                <div className="ai-cell-muted">暂无附件，可在下方重新上传。</div>
              ) : (
                <DataTable
                  flush
                  minWidth={520}
                  head={
                    <>
                      <th>文件名</th>
                      <th>大小</th>
                      <th>上传时间</th>
                      <th>操作</th>
                    </>
                  }
                >
                  {attachments.map((att: any) => {
                    const href = `/api/admin/candidates/${encodeURIComponent(report.candidateId)}/attachments/${encodeURIComponent(att.id)}/download`;
                    return (
                      <tr key={att.id}>
                        <td data-label="文件名">
                          <a href={href} className="ai-link">
                            {att.filename}
                          </a>
                        </td>
                        <td data-label="大小" className="ai-cell-sub">
                          {formatSize(att.sizeBytes)}
                        </td>
                        <td data-label="上传时间" className="ai-cell-sub">
                          {new Date(att.uploadedAt).toLocaleString("zh-CN", { hour12: false })}
                        </td>
                        <td data-label="操作">
                          <a href={href} className="ai-link">
                            下载
                          </a>
                        </td>
                      </tr>
                    );
                  })}
                </DataTable>
              )}
            </CardBody>
          </Card>

          {/* 手动报告也可以补传 / 重传附件 (关联 reportId, 上传后刷新列表) */}
          <ReportAttachmentUpload
            candidateId={report.candidateId}
            candidateName={report.candidate?.name ?? null}
            reportId={report.id}
          />

          <div className="ai-foot">
            报告编号: <span className="ai-code">{report.id}</span> · 上传时间:{" "}
            {new Date(report.createdAt).toLocaleString("zh-CN", { hour12: false })}
          </div>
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
            <div className="ai-note ai-note--danger">
              <Icon name="alert" size={16} className="ai-note__icon" />
              <div>报告数据损坏, 无法解析报告内容。请重新生成一份报告。</div>
            </div>
          </CardBody>
        </Card>
      </div>
    );
  }

  const rec = sections.aiRecommendation;
  const overallScore = report.overallScore ?? rec.overallScore;
  const matchScore = report.matchScore;
  const confidence = report.confidence ?? rec.confidence;
  const strengths = report.strengths ? parseJsonLoose(report.strengths) : rec.strengths;
  const concerns = report.concerns ? parseJsonLoose(report.concerns) : rec.concerns;
  const profileMatch = report.profileMatch ?? null;
  const interviewStage = report.interviewStage ?? null;
  const offerProbability = typeof report.offerProbability === "number" ? report.offerProbability : null;
  const offerProbabilityReason = report.offerProbabilityReason ?? null;
  const recKey = report.recommendation as FcgRecommendation;

  // 在线编辑权限: 报告创建者, 或 admin / boss / leader
  const canEdit =
    report.createdById === me.id ||
    ["admin", "boss", "leader"].includes(me.role || "");

  return (
    <div className="ai-report">
      <PageHeader
        breadcrumb={
          <Link href="/fcg-recommend" className="ai-link">
            返回报告列表
          </Link>
        }
        title={
          <span className="fcg-title-row">
            {report.title}
            <Tag tone={REC_TAG_TONE[recKey] || "neutral"}>
              {RECOMMENDATION_LABELS[recKey] || report.recommendation}
            </Tag>
          </span>
        }
        description={
          <div className="ai-report__meta">
            <span>
              客户 <b>{report.clientName}</b>
            </span>
            <span>
              岗位 <b>{report.jobTitle}</b>
            </span>
            {report.candidate && (
              <span>
                候选人{" "}
                <b>
                  {report.candidate.name}
                  {report.candidate.currentCompany ? ` (${report.candidate.currentCompany})` : ""}
                </b>
              </span>
            )}
            {report.project && (
              <span>
                项目 <b>{report.project.title}</b>
              </span>
            )}
          </div>
        }
        actions={<ReportExportBar reportId={report.id} />}
      />

      <div className="ai-stack">
        {/* 在线编辑报告 (仅创建者 / admin / boss / leader 可见) */}
        {canEdit ? (
          <ReportEditPanel
            reportId={report.id}
            initialSections={sections}
            initialTitle={report.title}
          />
        ) : null}

        {projectReviewBanner}

        {nextActionsNode}

        {reviewNode}

        {/* 推荐报告附件上传入口 (2026-12-15): 报告环节原先没有上传附件的地方,
            复用候选人附件接口, 存进 type=recommendation。 */}
        <ReportAttachmentUpload
          candidateId={report.candidateId}
          candidateName={report.candidate?.name ?? null}
          reportId={report.id}
        />

        {/* 评分卡 */}
        <Card>
          <CardBody>
            <div className="ai-stat-row">
              <StatTile label="综合评分" value={overallScore ?? "—"} hint="满分 100" accent />
              <StatTile label="匹配度" value={matchScore ?? "—"} hint="满分 100" />
              <StatTile
                label="AI 置信度"
                value={confidence ? `${Math.round(confidence * 100)}%` : "—"}
                hint="AI 自评置信度"
              />
            </div>

            {/* 3 维度: 画像匹配度 + 面试进度 + Offer 概率 */}
            <div className="ai-dims fcg-dims" >
              <div className="ai-dim">
                <div className="ai-dim__label">画像匹配度</div>
                <div className={`ai-dim__value ${profileMatch == null ? "ai-score--muted" : `ai-score--${scoreTone(profileMatch)}`}`}>
                  {profileMatch == null ? "—" : profileMatch}
                  {profileMatch != null && <span className="ai-cell-sub"> / 100</span>}
                </div>
                <div className="ai-dim__hint">5 维评分均值 (客观)</div>
              </div>
              <div className="ai-dim">
                <div className="ai-dim__label">面试进度</div>
                <div className="ai-dim__value fcg-stage-val" >
                  {interviewStage || <span className="ai-score--muted">—</span>}
                </div>
                <div className="ai-dim__hint">项目阶段快照</div>
              </div>
              <div className="ai-dim">
                <div className="ai-dim__label">Offer 概率</div>
                <div className={`ai-dim__value ${offerProbability == null ? "ai-score--muted" : `ai-score--${probTone(offerProbability)}`}`}>
                  {offerProbability == null ? "—" : `${Math.round(offerProbability * 100)}%`}
                </div>
                <div className="ai-bar fcg-offer-bar" >
                  <div
                    className={`ai-bar__fill ${offerProbability == null ? "" : `ai-bar__fill--${probTone(offerProbability)}`}`}
                    style={{ width: offerProbability == null ? "0%" : `${Math.round(offerProbability * 100)}%` }}
                  />
                </div>
                <div className="ai-dim__hint fcg-prob-hint" >
                  {offerProbabilityReason || (offerProbability == null ? "无项目或 AI 未给出预测" : "无预测理由")}
                </div>
              </div>
            </div>

            {/* 简历脱敏状态 */}
            <div className="ai-redact">
              <div className="ai-redact__row">
                <span>简历脱敏状态</span>
                <span>
                  {redactStatus ? (
                    <>
                      档位 <b>{REDACT_LEVEL_LABEL[redactStatus.level] || redactStatus.level}</b> · 脱敏字段{" "}
                      <b>{redactStatus.fieldCount}</b> 个
                      {redactStatus.at ? ` · ${redactStatus.at.slice(0, 10)}` : ""}
                    </>
                  ) : (
                    "未脱敏 (可在候选人详情页点「简历脱敏」按钮处理)"
                  )}
                </span>
              </div>
              {redactStatus && profileMatch != null && redactStatus.level === "light" && profileMatch >= 80 && (
                <div className="ai-redact__tip">
                  提示: 画像匹配度 {profileMatch} 分以上, 当前档位仅脱敏手机号。建议提升脱敏档位
                  (手机 + 邮箱 + 身份证 + 银行卡 + 护照 等 8 个字段) 后再生成报告发给客户。
                </div>
              )}
            </div>
          </CardBody>
        </Card>

        {/* 一、基本信息 */}
        <Card>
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
        <Card>
          <CardHeader title="二、自我评价" />
          <CardBody>
            <div className="fcg-para">{sections.selfEvaluation || "—"}</div>
          </CardBody>
        </Card>

        {/* 三、教育背景 */}
        <Card>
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
        <Card>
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
        <Card>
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
                    <div className="ai-exp__sub fcg-exp-gap" >
                      {w.reportTo && <span>汇报: {w.reportTo}</span>}
                      {w.reportTo && w.subordinates && <span> · </span>}
                      {w.subordinates && <span>下属: {w.subordinates}</span>}
                    </div>
                  )}
                  {w.responsibilities?.length > 0 && (
                    <div className="fcg-exp-gap">
                      <div className="ai-exp__label">主要职责</div>
                      <ul className="ai-list-pad">
                        {w.responsibilities.map((r, j) => (
                          <li key={j}>{r}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {w.achievements?.length > 0 && (
                    <div className="fcg-exp-gap">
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
          <Card>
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
                  <div className="fcg-proj-desc">{p.description}</div>
                </div>
              ))}
            </CardBody>
          </Card>
        )}

        {/* 七、AI 推荐评估 */}
        <Card>
          <CardHeader title="七、AI 推荐评估" />
          <CardBody>
            <div className="ai-eval fcg-eval" >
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
              <div className="ai-exp__label fcg-key-label" >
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

        {/* 报告元信息 */}
        <div className="ai-foot">
          报告编号: <span className="ai-code">{report.id}</span> · 生成时间:{" "}
          {new Date(report.createdAt).toLocaleString("zh-CN", { hour12: false })}
        </div>
      </div>
    </div>
  );
}

