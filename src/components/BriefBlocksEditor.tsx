// AI Hunter · 岗位摘要四段编辑器 (2026-12-17)
//
// 项目编辑页 / 新建项目页主界面的填写入口: 顾问只写 4 段自然语言摘要
// (岗位职责 / 岗位要求 / 人才画像 / 备注), AI 再据此拆成结构化 jobBrief 供评分链路使用。
//
// 只负责渲染与回传, 不改库; 颜色走设计系统, 无硬编码色值、无 emoji。

"use client";

import { Card, CardBody, CardHeader, Field } from "@/components/ds";
import {
  JOB_BRIEF_BLOCK_KEYS,
  JOB_BRIEF_BLOCK_LABELS,
  type JobBriefBlocks,
  type JobBriefBlockKey,
} from "@/lib/job-brief-blocks";

interface Props {
  value: JobBriefBlocks;
  onChange: (next: JobBriefBlocks) => void;
  disabled?: boolean;
}

const BLOCK_META: Record<JobBriefBlockKey, { hint: string; placeholder: string; rows: number }> = {
  responsibilities: {
    hint: "主要职责与权限，每行一条；AI 会据此拆出「主要职责」",
    placeholder:
      "例：\n1. 组织年度战略目标和经营计划的制订与监督执行\n2. 组织制度、流程体系的建立与完善\n3. 政府、协会等对接和接待工作",
    rows: 5,
  },
  requirements: {
    hint: "学历、年限、必备技能、硬性条件、红线、加分项都可以写在这里",
    placeholder:
      "例：\n本科以上学历；5 年以上中大型企业总裁办管理经验\n必备：政府外协接待经验、制度流程搭建\n红线：频繁跳槽\n加分：上市公司总裁办经验",
    rows: 6,
  },
  profile: {
    hint: "目标公司、寻访关键词、期望人选因素、面试必问",
    placeholder:
      "例：\n目标公司：皇派门窗、欧派家居\n关键词：总裁办主任、总经办、行政总监\n期望人选：看重稳定性与文字功底\n面试必问：政府/协会资源能否带到新公司？",
    rows: 5,
  },
  notes: {
    hint: "人数、汇报对象、工作地点、薪酬、到岗时间、行业分析等",
    placeholder:
      "例：\n1 人，汇报总裁，带 3-5 人，广东佛山\n月固定 3.5-5 万 × 13 薪，五险一金\n行业：门窗建材头部企业，重视政府项目申报",
    rows: 4,
  },
};

export default function BriefBlocksEditor({ value, onChange, disabled = false }: Props) {
  const set = (key: JobBriefBlockKey, next: string) => onChange({ ...value, [key]: next });

  return (
    <Card>
      <CardHeader
        title="岗位摘要（4 段）"
        description="按你习惯的方式把岗位写清楚即可；AI 会自动拆成评分用的详细字段，下游评分与推荐报告仍读取结构化字段"
      />
      <CardBody>
        {JOB_BRIEF_BLOCK_KEYS.map((key) => {
          const meta = BLOCK_META[key];
          return (
            <Field key={key} label={JOB_BRIEF_BLOCK_LABELS[key]} hint={meta.hint} full>
              <textarea
                className="ds-field__control"
                rows={meta.rows}
                value={value[key] || ""}
                placeholder={meta.placeholder}
                aria-label={JOB_BRIEF_BLOCK_LABELS[key]}
                disabled={disabled}
                onChange={(e) => set(key, e.target.value)}
              />
            </Field>
          );
        })}
      </CardBody>
    </Card>
  );
}
