// AI Hunter · 简历批量导入 API (2026-12-11)
//
// POST /api/resume/batch-import     (multipart/form-data, 字段 files 可重复)
//   → { ok, jobId, total }
//   立即返回, 后台并发处理 (抽文本 + 解析 + 查重), 前端轮询下面这个端点看进度。
//
// GET /api/resume/batch-import?jobId=xxx
//   → { ok, job: { id, status, total, done, items: [...] } }
//
// 说明: **本端点只做读取侧的工作** (抽文本/解析/查重), 不写库。
//   入库由前端逐条调 POST /api/extension/ingest (已上线的写入路径) ——
//   批量功能不碰核心写入逻辑, 也守住"写操作必须由人点确认"这条铁律。

import { NextRequest, NextResponse } from "next/server";
import { getSession, authErrorResponse } from "@/lib/admin-auth";
import {
  startBatchJob,
  getBatchJob,
  BATCH_MAX_FILES,
  MAX_UPLOAD_BYTES,
  checkUploadSize,
} from "@/lib/resume-batch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  let session: any;
  try {
    session = getSession(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    // formData() 抛异常最常见的原因是**请求体超过 Next.js 的 10MB 硬上限** ——
    // 那种情况下用户看到的不能是"请用 multipart/form-data 上传"(他确实是这么传的)。
    const oversize = checkUploadSize(req);
    if (oversize) {
      return NextResponse.json({ error: "batch_too_large", message: oversize.message }, { status: 413 });
    }
    return NextResponse.json({ error: "invalid_form", message: "请用 multipart/form-data 上传" }, { status: 400 });
  }

  const raw = form.getAll("files");
  const files = raw.filter((f): f is File => typeof f !== "string");
  if (!files.length) {
    return NextResponse.json({ error: "missing_files", message: "没有收到文件" }, { status: 400 });
  }
  if (files.length > BATCH_MAX_FILES) {
    return NextResponse.json(
      { error: "too_many_files", message: `一次最多 ${BATCH_MAX_FILES} 份, 收到 ${files.length} 份` },
      { status: 400 },
    );
  }

  let totalSize = 0;
  for (const f of files) {
    if (f.size > MAX_UPLOAD_BYTES) {
      return NextResponse.json(
        {
          error: "file_too_large",
          message: `${f.name} 太大 (${(f.size / 1024 / 1024).toFixed(1)}MB), 单份限制 ${(MAX_UPLOAD_BYTES / 1024 / 1024).toFixed(0)}MB`,
        },
        { status: 400 },
      );
    }
    totalSize += f.size;
  }
  if (totalSize > MAX_UPLOAD_BYTES) {
    return NextResponse.json(
      {
        error: "batch_too_large",
        message: `这一批总共 ${(totalSize / 1024 / 1024).toFixed(1)}MB, 超过 ${(MAX_UPLOAD_BYTES / 1024 / 1024).toFixed(0)}MB 上限, 请分批上传`,
      },
      { status: 400 },
    );
  }

  const payload: { fileName: string; base64: string }[] = [];
  for (const f of files) {
    const buf = Buffer.from(await f.arrayBuffer());
    payload.push({ fileName: f.name || "简历", base64: buf.toString("base64") });
  }

  const job = startBatchJob({ ownerId: session.id, files: payload });
  return NextResponse.json({ ok: true, jobId: job.id, total: job.total });
}

export async function GET(req: NextRequest) {
  let session: any;
  try {
    session = getSession(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const jobId = req.nextUrl.searchParams.get("jobId") || "";
  const job = getBatchJob(jobId);
  if (!job) {
    return NextResponse.json({ error: "job_not_found", message: "作业不存在或已过期" }, { status: 404 });
  }
  if (job.ownerId !== session.id) {
    return NextResponse.json({ error: "forbidden", message: "不是你的作业" }, { status: 403 });
  }

  return NextResponse.json({
    ok: true,
    job: {
      id: job.id,
      status: job.status,
      total: job.total,
      done: job.items.filter((i) => i.status === "done" || i.status === "error").length,
      items: job.items,
    },
  });
}
