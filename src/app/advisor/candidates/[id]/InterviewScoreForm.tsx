"use client";

// AI Hunter · 面试分项评分录入表单
//
// 为什么单独做成一个可 import 的组件、而不是塞进候选人详情页:
//   详情页正由另一条线在改, 并行改同一个页面必然冲突。这个表单只依赖 candidateId,
//   谁负责详情页就谁决定挂在哪 (放在"面试"区块下面最合适)。
//
// 为什么四个分数都允许留空:
//   一轮面试往往只评其中几项 (技术面评协作/抗压, HR 面才评文化契合), 强制必填
//   只会逼出假数据。留空 = 这一项本轮没有证据, 画像侧不会采信。
//   但四项全空则没有意义, 前后端都会拦 (后端 400 兜底)。
//
// 为什么"评分依据"必填:
//   这四项最终会以 measured(强度 0.95) 进人才画像。没有文字理由的 85 分,
//   就是无法追溯的高置信度, 比不评分更糟。

import { useState } from "react";
import { useRouter } from "next/navigation";

import { Banner, Button, Card, CardBody, CardHeader, Field } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import { SCORE_FIELDS, SCORE_FIELD_LABELS, type ScoreField } from "@/lib/interview-score";

export interface InterviewScoreFormProps {
  candidateId: string;
  /** 建议轮次: 详情页按已有评分算 max(round)+1 传进来, 少一次手填出错 (第三十七轮) */
  defaultRound?: number;
  /** 保存成功后的回调 (可选): 详情页可用来刷新自己的数据, 不传就只 router.refresh() */
  onSaved?: () => void;
}

/** 表单内部状态统一用字符串, 空串天然表达"这项没评" */
type ScoreFormState = Record<ScoreField, string>;

const EMPTY_SCORES: ScoreFormState = {
  collaboration: "",
  resilience: "",
  innovation: "",
  cultureFit: "",
};

export default function InterviewScoreForm({ candidateId, defaultRound, onSaved }: InterviewScoreFormProps) {
  const router = useRouter();

  const [scores, setScores] = useState<ScoreFormState>(EMPTY_SCORES);
  const [round, setRound] = useState(String(defaultRound && defaultRound > 0 ? defaultRound : 1));
  const [interviewer, setInterviewer] = useState("");
  const [note, setNote] = useState("");

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);
  /**
   * 同轮已有评分 (服务端 409 回传)。
   * 第三十七轮: 一人一轮只留一条, 但默认不覆盖 —— 另一位面试官可能刚录完同一轮。
   * 只有用户明确点"覆盖"才带 overwrite=true 重提。
   */
  const [dup, setDup] = useState<{ message: string; interviewer?: string | null; note?: string } | null>(null);

  const setScore = (field: ScoreField, value: string) => {
    setScores((prev) => ({ ...prev, [field]: value }));
    // 用户一改输入就把上次的成功/失败提示清掉, 避免提示和当前状态不一致
    setOkMsg(null);
    setError(null);
  };

  const filledCount = SCORE_FIELDS.filter((f) => scores[f].trim() !== "").length;

  const submit = async (e: React.FormEvent | null, overwrite = false) => {
    e?.preventDefault();
    if (saving) return;

    setError(null);
    setOkMsg(null);
    if (!overwrite) setDup(null);

    // 前端先拦一次"全空", 省一次往返; 真正的规则以后端校验为准
    if (filledCount === 0) {
      setError("至少填写一项评分");
      return;
    }
    if (!note.trim()) {
      setError("请填写评分依据");
      return;
    }

    // 空串转为 null 再发: 后端约定 "null = 本轮没评这一项", 而不是 0 分
    const body: Record<string, unknown> = {
      collaboration: scores.collaboration.trim() === "" ? null : Number(scores.collaboration),
      resilience: scores.resilience.trim() === "" ? null : Number(scores.resilience),
      innovation: scores.innovation.trim() === "" ? null : Number(scores.innovation),
      cultureFit: scores.cultureFit.trim() === "" ? null : Number(scores.cultureFit),
      round: round.trim() === "" ? 1 : Number(round),
      interviewer: interviewer.trim() || null,
      note: note.trim(),
      ...(overwrite ? { overwrite: true } : {}),
    };

    setSaving(true);
    try {
      const res = await fetch(`/api/candidates/${candidateId}/interview-scores`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        credentials: "same-origin", // 鉴权走 cookie 会话, 与项目统一约定一致
      });
      const j = await res.json().catch(() => ({}));
      if (res.status === 409 && j?.error === "duplicate_round") {
        // 不抛异常: 这不是失败, 是"要不要覆盖"的确认点
        setDup({ message: j.message, interviewer: j.existing?.interviewer, note: j.existing?.note });
        return;
      }
      if (!res.ok || !j?.ok) {
        throw new Error(j?.message || `保存失败 (HTTP ${res.status})`);
      }

      setOkMsg(
        `${overwrite ? "已覆盖" : "已保存"}第 ${body.round} 轮面试评分 (${filledCount} 项)`
      );
      setDup(null);
      // 清空表单但保留轮次和面试官: 通常同一位面试官会连着录同一轮的多位候选人
      setScores(EMPTY_SCORES);
      setNote("");
      onSaved?.();
      // 让服务端组件 (详情页 / 画像) 重新取数据, 否则画像上的四条软技能不会立刻更新
      router.refresh();
    } catch (err: any) {
      setError(err?.message || "保存失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader title="面试评分 (软技能四项)" />
      <CardBody>
        <form onSubmit={submit} className="grid gap-4">
          <p className="text-xs text-[color:var(--ds-text-3)]">
            0-100 整数, 留空表示本轮未评该项。四项至少填一项; 这些分数会作为人才画像
            协作 / 抗压 / 创新 / 文化契合的实测证据。
          </p>

          {/* 四个分数: 0-100 可直接对齐画像量纲, 不做任何换算 */}
          <div className="pg-form-grid">
            {SCORE_FIELDS.map((field) => (
              <Field key={field} label={SCORE_FIELD_LABELS[field]}>
                <input
                  className="ds-field__control pg-field-narrow"
                  type="number"
                  min={0}
                  max={100}
                  step={1}
                  inputMode="numeric"
                  placeholder="留空 = 未评"
                  value={scores[field]}
                  onChange={(e) => setScore(field, e.target.value)}
                />
              </Field>
            ))}
          </div>

          <div className="pg-form-grid">
            <Field label="轮次">
              <input
                className="ds-field__control pg-field-narrow"
                type="number"
                min={1}
                step={1}
                value={round}
                onChange={(e) => setRound(e.target.value)}
              />
            </Field>
            <Field label="面试官">
              <input
                className="ds-field__control"
                type="text"
                placeholder="姓名或工号, 可留空"
                value={interviewer}
                onChange={(e) => setInterviewer(e.target.value)}
              />
            </Field>
          </div>

          <Field label="评分依据" required>
            <textarea
              className="ds-field__control"
              rows={3}
              placeholder="例如: 跨部门推进项目时主动对齐三方, 冲突场景下仍能给出方案"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>

          {dup && (
            <Banner tone="warn" icon={<Icon name="alert" size={16} />}>
              <div className="grid gap-2">
                <span>{dup.message}</span>
                {dup.note && (
                  <span className="text-xs text-[color:var(--ds-text-3)]">原依据: {dup.note}</span>
                )}
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="primary"
                    disabled={saving}
                    onClick={() => submit(null, true)}
                  >
                    覆盖这一轮
                  </Button>
                  <Button type="button" variant="ghost" onClick={() => setDup(null)}>
                    取消, 换个轮次
                  </Button>
                </div>
              </div>
            </Banner>
          )}

          {error && (
            <Banner tone="danger" icon={<Icon name="x-circle" size={16} />}>
              {error}
            </Banner>
          )}
          {okMsg && (
            <Banner tone="ok" icon={<Icon name="check-circle" size={16} />}>
              {okMsg}
            </Banner>
          )}

          <div className="flex items-center justify-end gap-3">
            <span className="text-xs text-[color:var(--ds-text-3)]">
              已填 {filledCount} / {SCORE_FIELDS.length} 项
            </span>
            <Button type="submit" variant="primary" disabled={saving}>
              {saving ? "保存中..." : "保存评分"}
            </Button>
          </div>
        </form>
      </CardBody>
    </Card>
  );
}
