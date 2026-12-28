// AI Hunter · Excel 导入中心 (2026-12-28 品聘借鉴 · 第 7 项)
//
// 入口: /advisor/candidates/import (批量导入简历卡片里也有链接)
// 说明: 不新增 npm 依赖 (无 xlsx 库), 只支持 Excel 另存为的 CSV / TSV 文本上传。
//       客户端 FileReader 解析 → 30 字段表头映射 (精确 + 常见别名) → 预览前 10 行 → POST /api/candidates/import。

import Link from "next/link";
import { PageHeader, Card, CardBody, CardHeader, Tag } from "@/components/ds";
import { IMPORT_FIELDS } from "@/lib/csv-parse";
import { ImportCenterClient } from "./ImportCenterClient";

export const dynamic = "force-dynamic";

export default function CandidateImportCenterPage() {
  return (
    <div className="pg-page">
      <PageHeader
        title="Excel 导入中心"
        description="支持 Excel 另存为 CSV / TSV，字段名与下列 30 个字段对齐；也支持常见别名自动匹配（如「所在城市」→ 城市）。"
        breadcrumb={
          <Link href="/advisor/candidates" className="pg-back-link">
            返回候选人列表
          </Link>
        }
        actions={
          <Link href="/advisor/candidates" className="ds-btn ds-btn--default ds-btn--md">
            返回候选人列表
          </Link>
        }
      />

      <div className="pg-stack">
        <Card>
          <CardHeader
            title="支持的 30 个字段"
            description="第一行请放表头；未命中的列会被忽略，不会阻塞导入。"
          />
          <CardBody>
            <div className="pg-chip-row">
              {IMPORT_FIELDS.map((f) => (
                <Tag
                  key={f.key}
                  tone="neutral"
                  size="sm"
                  title={f.aliases.length ? `别名：${f.aliases.join("、")}` : f.label}
                >
                  {f.label}
                </Tag>
              ))}
            </div>
            <p className="pg-muted pg-mt-2">
              示例表头：姓名, 公司, 职位, 邮箱, 手机, 城市, 工作年限, 行业, 职能, 学历, 期望工资 ...
            </p>
          </CardBody>
        </Card>

        <ImportCenterClient />
      </div>
    </div>
  );
}
