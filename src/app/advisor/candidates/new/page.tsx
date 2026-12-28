"use client";
// AI Hunter · 录入新候选人页面 (v0.7.39 新增)
// 用途: 顾问手动录入候选人, 走 prisma POST /api/admin/candidates
// v0.7.39 改造:
//   - 录入前查重: name 输入框 debounce 300ms 调 /api/admin/candidates/check-duplicate
//   - 命中疑似重复: 弹"是否查看已有"卡片 (避免重复录入)
//   - 5 段字段保留: 基础 + 当前职位 + 期望 + 备注 + 简历子表入口
//
// 后续 v0.7.40+:
//   - 解析后确认 UI (v0.7.20 双模式 PDF 解析完后跳这里 ?from=pdf&parsed=xxx)
//   - 候选人画像模板按钮

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

import { Banner, Button, Card, CardBody, CardHeader, Field, PageHeader } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";

interface Duplicate {
  id: string;
  name: string;
  phone: string;
  currentCompany: string;
  currentPosition: string;
  ownerId: string;
  ownerName: string;
  matchType: "name" | "phone" | "both";
  updatedAt: string;
}


const MATCH_LABEL: Record<Duplicate["matchType"], string> = {
  name: "姓名匹配",
  phone: "手机号匹配",
  both: "姓名和手机号都匹配",
};

export default function NewCandidatePage() {
  const router = useRouter();

  // 基础字段
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [currentCompany, setCurrentCompany] = useState("");
  const [currentPosition, setCurrentPosition] = useState("");
  const [totalWorkYears, setTotalWorkYears] = useState("");
  const [expectedSalary, setExpectedSalary] = useState("");
  const [notes, setNotes] = useState("");
  // 2026-12-22 品聘借鉴: 人才类型
  const [candidateType, setCandidateType] = useState("resume");

  // 状态
  const [duplicates, setDuplicates] = useState<Duplicate[]>([]);
  const [checking, setChecking] = useState(false);
  const [showDupCard, setShowDupCard] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 查重 debounce
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
    }
    if (name.trim().length < 2 && !phone.trim()) {
      setDuplicates([]);
      setShowDupCard(false);
      return;
    }
    debounceRef.current = setTimeout(async () => {
      setChecking(true);
      try {
        const params = new URLSearchParams();
        if (name.trim()) params.set("name", name.trim());
        if (phone.trim()) params.set("phone", phone.trim());
        const res = await fetch(`/api/admin/candidates/check-duplicate?${params}`);
        if (res.ok) {
          const data = await res.json();
          setDuplicates(data.duplicates || []);
          setShowDupCard((data.duplicates || []).length > 0);
        }
      } catch {
        // 静默
      } finally {
        setChecking(false);
      }
    }, 300);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [name, phone]);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!name.trim()) {
      setError("姓名必填");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/admin/candidates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          phone: phone.trim() || undefined,
          email: email.trim() || undefined,
          currentCompany: currentCompany.trim() || undefined,
          currentPosition: currentPosition.trim() || undefined,
          totalWorkYears: totalWorkYears ? Number(totalWorkYears) : undefined,
          expectedSalary: expectedSalary ? Number(expectedSalary) : undefined,
          notes: notes.trim() || undefined,
          candidateType,
        }),
      });

      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.message || `HTTP ${res.status}`);
      }
      const data = await res.json();
      // 跳到候选人详情页
      router.push(`/advisor/candidates/${data.candidate?.id || data.id}`);
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="pg-page pg-page--narrow">
      <PageHeader
        title="录入新候选人"
        description="姓名/手机号输入时, 系统会自动查重, 命中疑似重复会提示"
        breadcrumb={
          <Link href="/advisor/candidates" className="pg-back-link">
            <Icon name="chevron-down" size={12} className="pg-icon-rotate" />
            返回候选人列表
          </Link>
        }
      />

      {/* 查重命中卡片 */}
      {showDupCard && (
        <Banner
          tone="warn"
          icon={<Icon name="alert" size={16} />}
          title={`疑似重复 (${duplicates.length} 条)`}
          action={
            <Button variant="ghost" size="sm" onClick={() => setShowDupCard(false)}>
              收起
            </Button>
          }
          className="pg-mb-4"
        >
          <p className="pg-sub">
            系统检测到库里已有相似候选人, 请确认是否真的新建 (避免重复录入):
          </p>
          <div className="pg-dup-list">
            {duplicates.map((d) => (
              <div key={d.id} className="pg-dup-item">
                <div className="pg-grow">
                  <Link href={`/advisor/candidates/${d.id}`} className="pg-dup-item__name">
                    {d.name}
                  </Link>
                  <span className="pg-dup-item__match">{MATCH_LABEL[d.matchType]}</span>
                  <div className="pg-muted">
                    {d.currentCompany && `${d.currentCompany} · `}
                    {d.currentPosition && `${d.currentPosition} · `}
                    维护人: {d.ownerName}
                  </div>
                </div>
                <Link href={`/advisor/candidates/${d.id}`} className="pg-btn-link pg-btn-link--ghost">
                  查看
                </Link>
              </div>
            ))}
          </div>
          <p className="pg-muted">确认是不同人? 直接提交即可, 系统会照常新建.</p>
        </Banner>
      )}

      <form onSubmit={onSubmit} className="pg-stack">
        {/* 基础字段 */}
        <Card>
          <CardHeader title="基础信息" />
          <CardBody>
            <Field label="姓名" required>
              <input
                className="ds-field__control"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="必填"
                autoFocus
              />
              {checking && <div className="pg-muted pg-mt-2">查重中...</div>}
            </Field>
            <div className="pg-form-grid">
              <Field label="手机号">
                <input
                  className="ds-field__control"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="11 位手机号"
                />
              </Field>
              <Field label="邮箱">
                <input
                  className="ds-field__control"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="可选"
                />
              </Field>
            </div>
          </CardBody>
        </Card>

        {/* 当前职位 */}
        <Card>
          <CardHeader title="当前职位" />
          <CardBody>
            <div className="pg-form-grid">
              <Field label="当前公司">
                <input
                  className="ds-field__control"
                  value={currentCompany}
                  onChange={(e) => setCurrentCompany(e.target.value)}
                />
              </Field>
              <Field label="当前职位">
                <input
                  className="ds-field__control"
                  value={currentPosition}
                  onChange={(e) => setCurrentPosition(e.target.value)}
                />
              </Field>
            </div>
            <Field label="工作年限">
              <input
                className="ds-field__control pg-field-narrow"
                type="number"
                value={totalWorkYears}
                onChange={(e) => setTotalWorkYears(e.target.value)}
                placeholder="数字, 如 5"
              />
            </Field>
          </CardBody>
        </Card>

        {/* 期望 */}
        <Card>
          <CardHeader title="期望" />
          <CardBody>
            <Field label="期望年薪 (万)">
              <input
                className="ds-field__control pg-field-narrow"
                type="number"
                value={expectedSalary}
                onChange={(e) => setExpectedSalary(e.target.value)}
                placeholder="数字, 如 60"
              />
            </Field>
            <Field label="人才类型">
              <select
                className="ds-field__control"
                value={candidateType}
                onChange={(e) => setCandidateType(e.target.value)}
              >
                <option value="resume">简历候选人</option>
                <option value="cc">CC 候选人（无简历）</option>
                <option value="talent">优质人才</option>
              </select>
            </Field>
            <Field label="备注">
              <textarea
                className="ds-field__control"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                rows={3}
              />
            </Field>
          </CardBody>
        </Card>

        {error && (
          <Banner tone="danger" icon={<Icon name="x-circle" size={16} />}>
            {error}
          </Banner>
        )}

        <div className="pg-row pg-row--end">
          <Link href="/advisor/candidates" className="pg-btn-link pg-btn-link--ghost">
            取消
          </Link>
          <Button type="submit" variant="primary" disabled={submitting}>
            {submitting ? "提交中..." : "录入候选人"}
          </Button>
        </div>
      </form>
    </div>
  );
}
