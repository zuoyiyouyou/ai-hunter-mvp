// AI Hunter · 推荐报告详情页「下一步」操作条 (2026-12-14)
//
// 背景: /fcg-recommend/[id] 报告生成后只有「导出 md / 导出 txt / 返回列表」,
// 报告发出去后没有任何入口把候选人推进到下一步 —— 实测生产报告 1 份、
// Recommendation 记录 0 条, 推荐从未进入客户反馈闭环。
//
// 三类动作与端点 (都带 credentials: "same-origin", 复用当前登录态):
//   1) 登记推荐: POST /api/recommendations { projectId, candidateId, reportUrl }
//        → 写入 Recommendation 表, 成为 /recommendations 推荐汇总页的数据源。
//        reportUrl 存相对路径 /fcg-recommend/${reportId}, 不写死域名 (换环境不失效)。
//        ⚠ 通用推荐模式 (projectId 为空) 没有关联项目, 接口会 400 projectId_required,
//          所以 projectId 为空时这个按钮直接不渲染, 而不是点了再报错。
//   2) 约面试: 跳 /interview/new?candidateId=...&projectId=...
//        → /interview/new 用 useSearchParams 读这两个参数 (candidateId 必填, projectId 可选);
//          projectId 为空时只带 candidateId, 避免拼出 projectId= 空参数。
//   3) 加入项目: POST /api/projects/[id]/candidates { candidateId }
//        → projectId 为空时同样不渲染 (没有项目可加)。
//        ⚠ 别走 /api/public-pool/candidates/[id]/add-to-project: 该接口对 admin 角色直接 403。
//        本接口 409 candidate_in_offer 表示候选人被 Offer 锁定, 后端 message 带具体项目和客户;
//        已在项目里时后端返回 200 action=already_in_project, 同样视为「已加入项目」。
//
// 防重复点击: 每个 POST 各自维护 loading + done 状态, 按钮 disabled 且文案变化;
// 另加 useRef 锁, 防同一帧内连点两次在 setState 生效前重复发请求。

"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useRef, useState } from "react";
import { Button, Card, CardBody } from "@/components/ds";

export type ReportNextActionsProps = {
  reportId: string;
  candidateId: string;
  candidateName?: string | null;
  /** 通用推荐模式下为 null: 无法登记推荐/加入项目, 只保留「约面试」 */
  projectId?: string | null;
  projectTitle?: string | null;
  /**
   * 2026-12-19: 服务端已查到进行中 (sent/read) 的推荐记录时传 true,
   * 按钮直接显示「已登记推荐」, 不再让用户点了才吃 409。
   */
  initialRegistered?: boolean;
};

// 后端有些错误只返回 error 码 (如 404 project_not_found) 没有 message,
// 这里把常见码翻成中文; 有 message 时优先显示后端原文 (如 409 candidate_in_offer 的完整说明)。
const ERROR_HINT: Record<string, string> = {
  project_not_found: "找不到关联项目，可能已被删除",
  candidate_not_found: "找不到该候选人",
  projectId_required: "缺少关联项目，无法登记推荐",
  candidateId_required: "缺少候选人，无法提交",
  duplicate: "该推荐已登记过，无需重复提交",
  already_registered: "该推荐已登记过，无需重复提交",
  already_exists: "该推荐已登记过，无需重复提交",
  candidate_in_offer: "候选人处于 Offer 阶段，无法加入新项目",
};

function readError(data: any, status: number, fallback: string): string {
  const message = typeof data?.message === "string" ? data.message.trim() : "";
  if (message) return message;
  const code = typeof data?.error === "string" ? data.error.trim() : "";
  if (code && ERROR_HINT[code]) return ERROR_HINT[code];
  if (code) return code;
  return `${fallback} (HTTP ${status})`;
}

export function ReportNextActions({
  reportId,
  candidateId,
  candidateName,
  projectId,
  projectTitle,
  initialRegistered = false,
}: ReportNextActionsProps) {
  const router = useRouter();
  // 空字符串也按「无关联项目」处理, 统一降级到通用推荐模式
  const pid = (projectId || "").trim() || null;
  const who = candidateName ? `「${candidateName}」` : "该候选人";

  const [registering, setRegistering] = useState(false);
  const [registered, setRegistered] = useState(!!initialRegistered);
  const [registerError, setRegisterError] = useState<string | null>(null);

  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  // 同帧连点锁: 状态更新是异步的, 光靠 state 判断挡不住双击
  const registerLock = useRef(false);
  const addLock = useRef(false);

  const register = useCallback(async () => {
    if (!pid || registering || registered || registerLock.current) return;
    registerLock.current = true;
    setRegistering(true);
    setRegisterError(null);
    try {
      const res = await fetch("/api/recommendations", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: pid,
          candidateId,
          // 存相对路径: 报告详情页路由本身, 换域名/端口都不失效
          reportUrl: `/fcg-recommend/${reportId}`,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        // 409 重复 / 404 找不到项目 都会把后端 message 或 error 码带出来
        setRegisterError(readError(data, res.status, "登记推荐失败"));
        return;
      }
      setRegistered(true);
      // 2026-12-19: refresh 让服务端重新查 linked Recommendation,
      // 报告页下方的「推荐审核与客户反馈」卡片不用手动刷新就会出来
      router.refresh();
    } catch (e: any) {
      setRegisterError(e?.message || "登记推荐失败，请检查网络后重试");
    } finally {
      registerLock.current = false;
      setRegistering(false);
    }
  }, [candidateId, pid, registered, registering, reportId, router]);

  const addToProject = useCallback(async () => {
    if (!pid || adding || added || addLock.current) return;
    addLock.current = true;
    setAdding(true);
    setAddError(null);
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(pid)}/candidates`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ candidateId }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        // 409 candidate_in_offer: 显示后端给的 Offer 项目/客户/状态完整说明
        setAddError(readError(data, res.status, "加入项目失败"));
        return;
      }
      // created 与 already_in_project 都算「已加入」, 不用让用户再点一次
      setAdded(true);
    } catch (e: any) {
      setAddError(e?.message || "加入项目失败，请检查网络后重试");
    } finally {
      addLock.current = false;
      setAdding(false);
    }
  }, [added, adding, candidateId, pid]);

  // 约面试: projectId 为空时只带 candidateId (通用推荐没有项目可关联)
  const interviewParams = new URLSearchParams({ candidateId });
  if (pid) interviewParams.set("projectId", pid);
  const interviewHref = `/interview/new?${interviewParams.toString()}`;

  return (
    <Card>
      <CardBody>
        <div className="uim-rna-row">
          <div className="uim-rna-head">
            <div className="uim-rna-title">下一步</div>
            <div className="uim-rna-sub">
              {pid
                ? projectTitle
                  ? `关联项目：${projectTitle}`
                  : "已关联项目"
                : "通用推荐模式：未关联项目，仅支持约面试"}
            </div>
          </div>

          {/* 登记推荐: 进 Recommendation 表, 成为 /recommendations 推荐汇总的数据源 */}
          {pid ? (
            <Button
              variant="primary"
              size="md"
              onClick={register}
              disabled={registering || registered}
              aria-busy={registering || undefined}
              title={`把${who}登记到推荐汇总，进入客户反馈闭环`}
            >
              {registering ? "登记中..." : registered ? "已登记推荐" : "登记推荐"}
            </Button>
          ) : null}

          {/* 约面试: 用 Link 而非 Button, 保留原生跳转/新标签页能力 */}
          <Link
            href={interviewHref}
            className="ds-btn ds-btn--default ds-btn--md"
            title={`为${who}新建面试`}
          >
            约面试
          </Link>

          {/* 加入项目: 只在有项目上下文时出现 */}
          {pid ? (
            <Button
              variant="default"
              size="md"
              onClick={addToProject}
              disabled={adding || added}
              aria-busy={adding || undefined}
              title={`把${who}加入${projectTitle ? `项目「${projectTitle}」` : "本项目"}`}
            >
              {adding ? "加入中..." : added ? "已加入项目" : "加入项目"}
            </Button>
          ) : null}
        </div>

        {registered ? (
          <div className="uim-rna-ok">
            已登记推荐，可在下方审核并录入客户反馈
          </div>
        ) : null}
        {registerError ? (
          <div
            role="alert"
            className="uim-rna-err"
          >
            登记推荐失败：{registerError}
          </div>
        ) : null}
        {addError ? (
          <div
            role="alert"
            className="uim-rna-err"
          >
            加入项目失败：{addError}
          </div>
        ) : null}
      </CardBody>
    </Card>
  );
}
