"use client";
// AI Hunter · P2 #7 5 列看板客户端组件 (v0.8.43 新增)
// 用途: 5 列 (sourced/contacted/interviewing/offered/placed) + HTML5 拖拽
// 调 PATCH /api/project-candidate/[pcId]/stage-5, 乐观更新 + 失败回滚
// 复用 PipelineBoard 思路 (v0.7.39), 简化: 不引 dnd-kit, 纯 HTML5 drag/drop

import { useState } from "react";
import Link from "next/link";
import {
  KANBAN_STAGES,
  KANBAN_STAGE_LABEL,
  type KanbanStage,
} from "@/lib/kanban-stages";

import type { TagTone } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";

interface Card {
  pcId: string;
  candidateId: string;
  name: string;
  currentCompany: string;
  currentPosition: string;
  currentLevel: string;
  location: string;
  yearsExp: number | null;
  stage: string;
  lastStageAt: string;
}

interface KanbanBoardProps {
  projectId: string;
  initialGrouped: Record<KanbanStage, Card[]>;
}

// 阶段 → 语义色调 (组件层自建, 不依赖 lib 里的色值表)
const STAGE_TONE: Record<KanbanStage, TagTone> = {
  sourced: "neutral",
  contacted: "info",
  interviewing: "accent",
  offered: "warn",
  placed: "ok",
};

function timeAgo(iso: string | Date): string {
  const t = typeof iso === "string" ? new Date(iso).getTime() : iso.getTime();
  const diff = Date.now() - t;
  const days = Math.floor(diff / 86400000);
  if (days <= 0) return "今日";
  if (days === 1) return "1 天前";
  if (days < 7) return `${days} 天前`;
  if (days < 30) return `${Math.floor(days / 7)} 周前`;
  return `${Math.floor(days / 30)} 月前`;
}

export function KanbanBoard({ projectId, initialGrouped }: KanbanBoardProps) {
  const [grouped, setGrouped] = useState(initialGrouped);
  const [draggingPcId, setDraggingPcId] = useState<string | null>(null);
  const [dragOverStage, setDragOverStage] = useState<KanbanStage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const findStageOf = (pcId: string): KanbanStage | null => {
    for (const s of KANBAN_STAGES) {
      if (grouped[s]?.some((c) => c.pcId === pcId)) return s;
    }
    return null;
  };

  const onDragStart = (e: React.DragEvent, pcId: string) => {
    setDraggingPcId(pcId);
    setError(null);
    setToast(null);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", pcId);
  };

  const onDragOver = (e: React.DragEvent, stage: KanbanStage) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setDragOverStage(stage);
  };

  const onDragLeave = (stage: KanbanStage) => {
    if (dragOverStage === stage) setDragOverStage(null);
  };

  const onDrop = async (e: React.DragEvent, targetStage: KanbanStage) => {
    e.preventDefault();
    const pcId = e.dataTransfer.getData("text/plain");
    setDraggingPcId(null);
    setDragOverStage(null);

    if (!pcId) return;
    const fromStage = findStageOf(pcId);
    if (!fromStage || fromStage === targetStage) return;

    const card = grouped[fromStage].find((c) => c.pcId === pcId);
    if (!card) return;
    const prev = grouped;
    setGrouped({
      ...grouped,
      [fromStage]: grouped[fromStage].filter((c) => c.pcId !== pcId),
      [targetStage]: [{ ...card, stage: targetStage, lastStageAt: new Date().toISOString() }, ...grouped[targetStage]],
    });

    try {
      const res = await fetch(`/api/project-candidate/${pcId}/stage-5`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          stage: targetStage,
          note: `5 列看板: ${KANBAN_STAGE_LABEL[fromStage]} → ${KANBAN_STAGE_LABEL[targetStage]}`,
        }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.message || `HTTP ${res.status}`);
      }
      setToast(`${card.name} → ${KANBAN_STAGE_LABEL[targetStage]}`);
      setTimeout(() => setToast(null), 2000);
    } catch (e: any) {
      setGrouped(prev);
      setError(e?.message || String(e));
      setTimeout(() => setError(null), 4000);
    }
  };

  return (
    <div>
      {error && (
        <div className="pg-notice pg-notice--danger pg-mb-4">
          <Icon name="x-circle" size={14} />
          <span>拖拽失败: {error} (已回滚)</span>
        </div>
      )}
      {toast && (
        <div className="pg-notice pg-notice--ok pg-mb-4">
          <Icon name="check-circle" size={14} />
          <span>{toast}</span>
        </div>
      )}

      <div className="pg-kanban">
        {KANBAN_STAGES.map((stage) => {
          const cards = grouped[stage] || [];
          const isOver = dragOverStage === stage;
          const tone = STAGE_TONE[stage];
          return (
            <div
              key={stage}
              onDragOver={(e) => onDragOver(e, stage)}
              onDragLeave={() => onDragLeave(stage)}
              onDrop={(e) => onDrop(e, stage)}
              className={`pg-kanban__col ${isOver ? "pg-kanban__col--over" : ""}`}
            >
              <div className={`pg-kanban__hd pg-kanban__hd--${tone}`}>
                <div className="pg-kanban__name">
                  <span className={`pg-kanban__dot pg-kanban__dot--${tone}`} />
                  <span>{KANBAN_STAGE_LABEL[stage]}</span>
                </div>
                <span className="pg-kanban__count">{cards.length}</span>
              </div>

              <div className="pg-kanban__cards">
                {cards.length === 0 ? (
                  <div className="pg-kanban__empty">拖候选人到这里</div>
                ) : (
                  cards.map((card) => (
                    <div
                      key={card.pcId}
                      draggable
                      onDragStart={(e) => onDragStart(e, card.pcId)}
                      className={`pg-kanban__card ${draggingPcId === card.pcId ? "pg-kanban__card--dragging" : ""}`}
                    >
                      <Link href={`/advisor/candidates/${card.candidateId}`} className="pg-kanban__person">
                        {card.name}
                      </Link>
                      {(card.currentCompany || card.currentPosition) && (
                        <div className="pg-kanban__meta">
                          {card.currentCompany}
                          {card.currentPosition && ` · ${card.currentPosition}`}
                        </div>
                      )}
                      {(card.currentLevel || card.yearsExp != null) && (
                        <div className="pg-kanban__meta">
                          {card.currentLevel}
                          {card.yearsExp != null && ` · ${card.yearsExp} 年`}
                        </div>
                      )}
                      {card.location && <div className="pg-kanban__meta">{card.location}</div>}
                      <div className="pg-kanban__time">{timeAgo(card.lastStageAt)}</div>
                      {(stage === "sourced") && (
                        <Link
                          href={`/candidates/${card.candidateId}/greet?projectId=${projectId}`}
                          className="pg-kanban__link"
                        >
                          AI 打招呼
                        </Link>
                      )}
                      {(stage === "contacted") && (
                        <Link
                          href={`/candidates/${card.candidateId}/followup?projectId=${projectId}`}
                          className="pg-kanban__link"
                        >
                          AI 跟进
                        </Link>
                      )}
                      {(stage === "interviewing" || stage === "offered") && (
                        <Link
                          href={`/interview/new?candidateId=${card.candidateId}&projectId=${projectId}`}
                          className="pg-kanban__link"
                        >
                          AI 约面试
                        </Link>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div className="pg-kanban__note">
        <strong>5 列看板说明</strong>:
        本视图把 11 个阶段简化成 5 个核心阶段, 老板/HR 快速看 pipeline. 老阶段会自动映射到对应列.
        拖拽即可改阶段. 跟 <Link href={`/advisor/projects/${projectId}/pipeline`} className="pg-map__inline-link">10 列 Pipeline</Link> 互不影响.
      </div>
    </div>
  );
}
