// AI Hunter · 候选人重复检查卡 (2026-12-10)
//
// ============== 为什么放在这里 ==============
//
// 查重这件事的真实动线是: 顾问看到一个候选人, 心里没底"是不是已经录过了",
// 于是**跳到这个人选所在的页面**, 在页面上点一下查重, 看到重复的是谁,
// 再决定怎么处理 (合并 / 更新 / 存成附件)。
//
// 所以查重**不是录入前的拦截流程**, 而是人选详情页上的一个动作 ——
// 放在这里, 顾问看到疑点时顺手就能查, 不用跳去别处。
//
// ============== 设计约束 ==============
//
// 1. **只查不动**: 本卡片只回答"有没有重复、重复的是谁"。
//    怎么处理由顾问自己去那个重复人选的页面决定 —— 不在里自动合并/覆盖。
// 2. 复用既有端点 `/api/extension/check-duplicate` (三维: 精确 / 公司 / LLM 履历段)。
// 3. 颜色全走 CSS 变量, 无硬编码 hex, 无 emoji (与同页其它卡片一致)。

"use client";

import { useState } from "react";

interface DedupHit {
  id: string;
  name?: string | null;
  currentCompany?: string | null;
  currentPosition?: string | null;
  phone?: string | null;
  email?: string | null;
}

interface DedupResult {
  isDuplicate?: boolean;
  matchBy?: string | null;
  matchFields?: string[] | null;
  confidence?: number | null;
  reason?: string | null;
  candidate?: DedupHit | null;
}

const MATCH_LABEL: Record<string, string> = {
  exact: "姓名+手机 完全一致",
  phone: "手机号一致",
  email: "邮箱一致",
  company: "姓名+公司一致",
  llm: "简历履历段模糊匹配",
};

export default function DuplicateCheckCard({
  candidateId,
  name,
  email,
  phone,
  currentCompany,
}: {
  candidateId: string;
  name: string;
  email?: string | null;
  phone?: string | null;
  currentCompany?: string | null;
}) {
  const [state, setState] = useState<"idle" | "loading" | "done" | "error">("idle");
  const [result, setResult] = useState<DedupResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setState("loading");
    setError(null);
    try {
      const r = await fetch("/api/extension/check-duplicate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          name,
          email: email || undefined,
          phone: phone || undefined,
          currentCompany: currentCompany || undefined,
          // 2026-12-10: 排除自己 —— 顾问就是拿这个人选自己查, 不排除必然命中自己
          excludeCandidateId: candidateId,
        }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data?.message || `查重失败 (http ${r.status})`);
      setResult(data);
      setState("done");
    } catch (e: any) {
      setError(String(e?.message || e).slice(0, 160));
      setState("error");
    }
  }

  const hit = result?.candidate;
  const isSelf = hit && hit.id === candidateId;

  return (
    <section id="section-duplicate" aria-label="重复检查" className="v740-side-card">
      <h2 className="v740-side-card-hd">
        重复检查
        <span className="dcc-tag-sub">查重</span>
      </h2>
      <div className="v740-side-card-bd">
        <div className="dcc-intro">
          库里有同一个人吗？查完自己去那个人选页处理
        </div>
        <button
          type="button"
          className="ds-btn ds-btn--default ds-btn--sm"
          onClick={run}
          disabled={!name || state === "loading"}
        >
          查一下有没有重复
        </button>

        {/* 结果区 (aria-live: 查重结果出来后屏幕阅读器/Agent 能感知) */}
        <div aria-live="polite" className="dcc-result">
          {state === "loading" && (
            <span className="dcc-loading">查重中...</span>
          )}

          {state === "error" && (
            <div className="ds-banner dcc-error">
              查重失败: {error}
            </div>
          )}

          {state === "done" && result && (
            <div>
              {!result.isDuplicate ? (
                <div className="dcc-ok">未发现重复人选。</div>
              ) : isSelf ? (
                <div className="dcc-self">
                  命中的是这条记录自己, 说明查重把本人算进来了, 请忽略。
                </div>
              ) : (
                <div className="dcc-hit">
                  <div className="dcc-hit-title">
                    发现重复人选
                    {result.matchBy ? ` · ${MATCH_LABEL[result.matchBy] || result.matchBy}` : ""}
                    {typeof result.confidence === "number" ? ` · 置信度 ${result.confidence}` : ""}
                  </div>
                  {hit && (
                    <div className="dcc-hit-body">
                      <div>
                        <strong>{hit.name || "(无名)"}</strong>
                        {hit.currentCompany ? ` · ${hit.currentCompany}` : ""}
                        {hit.currentPosition ? ` · ${hit.currentPosition}` : ""}
                      </div>
                      {hit.phone ? <div className="dcc-muted">手机 {hit.phone}</div> : null}
                      {result.reason ? (
                        <div className="dcc-muted">判定依据: {result.reason}</div>
                      ) : null}
                      <a
                        href={`/advisor/candidates/${hit.id}`}
                        target="_blank"
                        rel="noreferrer"
                        className="dcc-hit-link"
                      >
                        打开那个人选去处理 →
                      </a>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
