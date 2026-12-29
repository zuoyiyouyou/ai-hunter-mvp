// AI Hunter · 推荐报告详情页「上传推荐报告附件」(2026-12-15)
//
// 背景 (维护者): 「推荐报告环节，有上传推荐报告附件入口吗？」
//   - 原先附件上传只在「候选人详情页」底部的 AttachmentSection (10 类, 含「推荐报告」),
//     进入推荐报告环节 (/fcg-recommend/[id]) 后没有任何上传入口。
//   - 这里在报告详情页补一个「上传推荐报告附件」, 复用既有候选人附件接口:
//       POST /api/admin/candidates/[id]/attachments (multipart: file + type=recommendation)
//     存进候选人附件的 recommendation 类型, 与候选人详情页附件区同一份数据。
//
// 权限: 后端 requireBusinessUser (advisor/leader/boss), admin/finance 无上传权限。
// 限制: 与候选人附件区一致, ≤ 20MB, 类型不限 (前端 file picker 建议常见文档/图片)。

"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Button, Card, CardBody } from "@/components/ds";

export function ReportAttachmentUpload({
  candidateId,
  candidateName,
  reportId,
}: {
  candidateId: string;
  candidateName?: string | null;
  /** 2026-12-29: 传入报告 id 时把附件挂到该报告上 (详情页手动上传报告也走这里), 上传成功后刷新页面 */
  reportId?: string | null;
}) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadedName, setUploadedName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function upload(file: File) {
    if (!file || uploading) return;
    setUploading(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append("type", "recommendation");
      if (reportId) fd.append("reportId", reportId);
      fd.append("file", file);
      const res = await fetch(
        `/api/admin/candidates/${encodeURIComponent(candidateId)}/attachments`,
        {
          method: "POST",
          credentials: "same-origin",
          body: fd,
        },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        setError(data?.message || data?.error || `上传失败 (HTTP ${res.status})`);
        return;
      }
      setUploadedName(data.attachment?.filename || file.name);
      // 刷新服务端组件 (报告详情页的「报告附件」列表会立即出现刚上传的文件)
      router.refresh();
    } catch (e: any) {
      setError(e?.message || "上传失败，请检查网络后重试");
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  return (
    <Card>
      <CardBody>
        <div className="uim-rau-row">
          <div className="uim-rau-head">
            <div className="uim-rau-title">推荐报告附件</div>
            <div className="uim-rau-sub">
              {uploadedName
                ? `已上传：${uploadedName}`
                : `上传到${candidateName ? `「${candidateName}」` : "候选人"}的附件区（类型：推荐报告）`}
            </div>
          </div>

          <input
            ref={inputRef}
            type="file"
            aria-label="选择推荐报告附件文件"
            accept=".pdf,.doc,.docx,.md,.txt,.png,.jpg,.jpeg"
            className="uim-rau-hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void upload(f);
            }}
          />
          <Button
            variant="default"
            size="md"
            onClick={() => inputRef.current?.click()}
            disabled={uploading}
            aria-busy={uploading || undefined}
            title="上传推荐报告附件（PDF / Word 等，≤ 20MB）"
          >
            {uploading ? "上传中..." : uploadedName ? "重新上传" : "上传推荐报告附件"}
          </Button>
        </div>

        {uploadedName ? (
          <div className="uim-rau-ok">
            已存入候选人附件的「推荐报告」类型，
            <Link href={`/advisor/candidates/${encodeURIComponent(candidateId)}`} className="ai-link">
              去候选人详情页查看
            </Link>
          </div>
        ) : null}
        {error ? (
          <div
            role="alert"
            className="uim-rau-err"
          >
            上传失败：{error}
          </div>
        ) : null}
      </CardBody>
    </Card>
  );
}
