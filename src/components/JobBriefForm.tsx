// AI Hunter · 猎头 SOP 职位分析表单 (v0.8.50.5)
//
// 字段分组对齐 FCG《客户委托职位说明书》《4+1 金字塔访谈表》《职位分析提示表》:
//   职位说明 / 任职资历 / 硬性条件与红线 / 加分项与目标公司 / 薪酬福利与行业分析。
//
// 编辑项目页与新建项目页共用; 只负责渲染与回传, 不改库 (保存由调用方走 API)。
// 颜色全部走设计系统 token, 无硬编码 hex, 无 emoji。

"use client";

import { Card, CardBody, CardHeader, Field } from "@/components/ds";
import {
  COMPETENCY_OPTIONS,
  JOB_BRIEF_LABELS,
  type JobBrief,
  type JobBriefTextKey,
} from "@/lib/job-brief";

const EDU_OPTIONS = ["", "不限", "大专", "本科", "统招本科", "硕士", "博士"];

interface Props {
  value: JobBrief;
  onChange: (next: JobBrief) => void;
}

export default function JobBriefForm({ value, onChange }: Props) {
  const set = <K extends keyof JobBrief>(k: K, v: JobBrief[K]) => onChange({ ...value, [k]: v });

  const text = (key: JobBriefTextKey, opts?: { placeholder?: string; full?: boolean; type?: string; hint?: string; select?: string[] }) => {
    const label = JOB_BRIEF_LABELS[key];
    const common = {
      className: "ds-field__control",
      value: value[key] as string,
      placeholder: opts?.placeholder || "",
      "aria-label": label,
    };
    const field = (
      <Field label={label} full={opts?.full} hint={opts?.hint}>
        {opts?.select ? (
          <select {...common} onChange={(e) => set(key, e.target.value as any)}>
            {opts.select.map((o) => (
              <option key={o} value={o}>
                {o || "未填"}
              </option>
            ))}
          </select>
        ) : opts?.full ? (
          <textarea
            {...common}
            rows={key === "responsibilities" || key === "industryAnalysis" ? 5 : 3}
            onChange={(e) => set(key, e.target.value as any)}
          />
        ) : (
          <input {...common} type={opts?.type || "text"} onChange={(e) => set(key, e.target.value as any)} />
        )}
      </Field>
    );
    // 设计系统没有 .ds-field--full 的跨列规则, 这里显式让多行字段占满整行
    return opts?.full ? (
      <div key={key} className="uim-jbf-full">
        {field}
      </div>
    ) : (
      <div key={key}>{field}</div>
    );
  };

  const toggleComp = (name: string) => {
    const cur = value.competencies || [];
    const next = cur.includes(name) ? cur.filter((x) => x !== name) : [...cur, name];
    set("competencies", next);
  };

  return (
    <>
      <Card>
        <CardHeader
          title="职位说明（SOP · 客户委托职位说明书）"
          description="汇报关系 / 团队规模 / 到岗时间与主要职责 —— 决定候选人「管多大盘子」是否对得上"
        />
        <CardBody>
          <div className="adv-form">
            <div className="adv-form-grid">
              {text("headcount", { placeholder: "例: 1人" })}
              {text("department", { placeholder: "例: 总裁办" })}
              {text("reportTo", { placeholder: "例: 总裁 / 董事长" })}
              {text("subordinates", { placeholder: "例: 带 3-5 人" })}
              {text("onboardTime", { placeholder: "例: 1 个月内 / 离职周期 1 个月" })}
              {text("workLocation", { placeholder: "例: 广东佛山" })}
              {text("vacancyReason", { placeholder: "例: 新增 / 前任离职继任" })}
              {text("upwardPath", { placeholder: "例: 副总裁 / 总经理助理" })}
              {text("responsibilities", {
                full: true,
                placeholder: "每行一条，例:\n组织年度战略目标和经营计划的制订与监督执行\n组织制度、流程体系的建立与完善",
                hint: "每行一条，写清职责与权限",
              })}
            </div>
          </div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="任职资历（学历 / 经验 / 专业技能 / 能力素质）"
          description="专业技能每行一条，岗位适配引擎据此判断「必备项命中率」"
        />
        <CardBody>
          <div className="adv-form">
            <div className="adv-form-grid">
              {text("educationMin", { select: EDU_OPTIONS })}
              {text("major", { placeholder: "例: 管理类 / 中文 / 不限" })}
              {text("ageLimit", { placeholder: "例: 35 岁以内" })}
              {text("genderPref", { placeholder: "不限则留空" })}
              {text("languageReq", { placeholder: "例: 英语可作为工作语言" })}
              {text("experienceYears", { placeholder: "例: 5年以上 / 5-10年" })}
              {text("industryBg", { placeholder: "例: 制造业 / 门窗建材 / 中大型企业" })}
              {text("certifications", { placeholder: "例: 人力资源管理师 / 驾照 / 培训经历" })}
              {text("personality", { placeholder: "例: 性格外向，作风严谨，有魄力" })}
              {text("professionalSkills", {
                full: true,
                placeholder: "每行一条，例:\n政府、协会等外联接待经验\n制度、流程体系搭建与落地\n经营计划编制与督导",
                hint: "每行一条可判断的必备能力（4-8 条最佳）",
              })}
            </div>
            <div className="uim-jbf-full">
            <Field label="能力素质模型（A-T 多选）">
              <div className="uim-jbf-comps">
                {COMPETENCY_OPTIONS.map((c) => {
                  const active = (value.competencies || []).includes(c);
                  return (
                    <button
                      key={c}
                      type="button"
                      className={`ds-btn ds-btn--sm ${active ? "ds-btn--primary" : "ds-btn--default"}`}
                      aria-pressed={active}
                      onClick={() => toggleComp(c)}
                    >
                      {c}
                    </button>
                  );
                })}
              </div>
            </Field>
            </div>
            {text("softSkills", {
              full: true,
              placeholder: "每行一条，例:\n组织协调沟通\n人际交往\n统筹计划能力",
            })}
          </div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="硬性条件与不录用红线"
          description="硬性条件会逐条与候选人比对；不满足会在评分中强制降级"
        />
        <CardBody>
          <div className="adv-form">
            <div className="adv-form-grid">
              {text("hardRequirements", {
                full: true,
                placeholder: "每行一条（建议 3 条），例:\n本科以上学历\n5 年以上中大型企业总裁办管理经验\n有政府外联与接待资源",
                hint: "每行一条，任一不满足即不通过",
              })}
              {text("redLines", {
                full: true,
                placeholder: "每行一条，例:\n频繁跳槽（2 年内 3 段经历）\n无政府外联经验",
                hint: "每行一条，触发即不录用",
              })}
              {text("excludeCompanies", {
                full: true,
                placeholder: "例: 同行竞品 / 房地产 / 保险行业",
                hint: "逗号或顿号分隔",
              })}
            </div>
          </div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="加分项、目标公司与寻访方向"
          description="对齐《职位分析提示表》与《新人寻访思路表》：目标公司 / 搜索关键词 / 面试必问"
        />
        <CardBody>
          <div className="adv-form">
            <div className="adv-form-grid">
              {text("bonusPoints", {
                full: true,
                placeholder: "每行一条，例:\n上市公司总裁办经验\n有项目申报成功案例",
              })}
              {text("targetCompanies", {
                full: true,
                placeholder: "每行一条（3-5 家标杆/竞争企业）",
              })}
              {text("searchKeywords", { placeholder: "逗号分隔，例: 总裁办主任、总经办、行政总监、政府事务" })}
              {text("candidateFocus", { placeholder: "例: 看重稳定性与文字功底，可接受异地" })}
              {text("interviewQuestions", {
                full: true,
                placeholder: "每行一条，例:\n过去主导过哪些制度流程落地？\n政府/协会资源能否带到新公司？",
                hint: "每行一条，会写进推荐理由",
              })}
            </div>
          </div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="薪酬福利与行业分析" description="薪酬结构细节与客户/行业背景，供匹配与推荐报告引用" />
        <CardBody>
          <div className="adv-form">
            <div className="adv-form-grid">
              {text("salaryDetail", {
                full: true,
                placeholder: "例: 月固定 3.5-5 万 × 13 薪，五险一金按实缴，年终奖 1-3 个月，包住宿",
              })}
              {text("industryAnalysis", {
                full: true,
                placeholder: "行业/客户分析: 赛道、规模、文化、当前挑战",
              })}
            </div>
          </div>
        </CardBody>
      </Card>
    </>
  );
}
