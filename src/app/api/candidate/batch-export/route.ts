// AI Hunter · M5 P4 P3 列表批量 (2026-09-03 维护者继续) — 批量导出候选人字段
// POST /api/candidate/batch-export
//   body: { candidateIds: string[], fields?: string[] }
//   出参:
//     - Content-Type: application/zip
//     - Content-Disposition: attachment; filename="批量候选人-{N}-{timestamp}.zip"
//     - Body: ZIP 文件 (内含 1 个 candidates.csv, N 个候选人为 N 行, UTF-8 BOM)
//
// 跟 v0.5 /api/candidates/batch-export (脱敏 zip) 区分:
//   - 老端点: 路径复数, 走 resume-redactor 脱敏, 返 N 个简历文件 + README.txt
//   - 新端点: 路径单数, 走纯 CSV 字段导出, 返 1 个 candidates.csv
//
// 字段默认 8 个 (覆盖 HR 月度盘点最常用):
//   name (姓名) + currentCompany (公司) + currentPosition (职位) + phone (电话)
//   + email (邮箱) + status (状态) + tags (标签 JSON join ";") + ownerName (拥有者)
//
// 鉴权: requireUser + getScopedUserIds (跟 batch-owner / batch-tags 一致)
// 限制: 单次最多 200 个候选人, 5 角色均可用
// 设计: 走 NODE.js 内置 zlib + 自写 zip header (跟 v0.5 脱敏导出风格一致, 零依赖)
//
// 实战铁律:
//   - 0 emoji (维护者反复要求)
//   - 失败不抛, 走 try-catch 返 500
//   - owner 关联通过 prisma.user.findUnique (D-58 v1.5 兼容字段)
//   - tags JSON 解析容错 (parseTagsJson fallback [])

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { parseStringList } from "@/lib/ingest-fields";
import { requireUser, authErrorResponse, getScopedUserIds } from "@/lib/admin-auth";
import { deflateRawSync } from "zlib";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VALID_FIELDS = [
  "name", "currentCompany", "currentPosition", "currentLevel", "location",
  "phone", "email", "expectedSalary", "status", "tags", "ownerName", "createdAt",
] as const;

const FIELD_LABELS: Record<string, string> = {
  name: "姓名",
  currentCompany: "公司",
  currentPosition: "职位",
  currentLevel: "职级",
  location: "城市",
  phone: "电话",
  email: "邮箱",
  expectedSalary: "期望薪资(万)",
  status: "状态",
  tags: "标签",
  ownerName: "拥有者",
  createdAt: "录入时间",
};

const DEFAULT_FIELDS = ["name", "currentCompany", "currentPosition", "phone", "email", "status", "tags", "ownerName"];

function csvEscape(v: any): string {
  if (v == null) return "";
  const s = String(v);
  if (s.includes(",") || s.includes('"') || s.includes("\n") || s.includes("\r")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

// 2026-11-30 第十五轮: 换成 parseStringList —— 库里 4 行 tags 是斜杠串 `"P7/架构师"`,
// 旧实现 JSON.parse 失败返空, 导出时这些人的标签列整列空白。
function tagsForExport(raw: unknown): string {
  return parseStringList(raw).join("; ");
}

// ============== ZIP 写入 (零依赖, 跟 v0.5 脱敏导出风格一致) ==============
// CRC32 (跟 zlib.crc32 一致)
const CRC_TABLE: number[] = (() => {
  const table: number[] = [];
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(buf: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZip(entries: { name: string; content: string | Uint8Array }[]): Buffer {
  const localHeaders: Buffer[] = [];
  const metas: { name: string; crc32: number; csize: number; size: number; offset: number }[] = [];
  let offset = 0;

  // 第 1 轮: local header + 压缩数据 + 记录 meta
  for (const entry of entries) {
    const data = typeof entry.content === "string" ? new TextEncoder().encode(entry.content) : entry.content;
    const nameBuf = Buffer.from(entry.name, "utf8");
    const compressed = deflateRawSync(Buffer.from(data));
    const crc32 = computeCrc32(data);
    const size = data.length;          // uncompressed
    const csize = compressed.length;   // compressed (跟 v0.5 老 zip 一致, 不混)

    // Local File Header (30 + name)
    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);  // signature
    local.writeUInt16LE(20, 4);            // version needed
    local.writeUInt16LE(0, 6);             // flags
    local.writeUInt16LE(8, 8);             // compression: deflate
    local.writeUInt16LE(0, 10);            // mod time
    local.writeUInt16LE(0, 12);            // mod date
    local.writeUInt32LE(crc32, 14);
    local.writeUInt32LE(csize, 18);        // compressed size (修: 之前写 size 错位)
    local.writeUInt32LE(size, 22);         // uncompressed size
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);            // extra field length
    nameBuf.copy(local, 30);

    localHeaders.push(local, Buffer.from(compressed));
    metas.push({ name: entry.name, crc32, csize, size, offset });
    offset += local.length + compressed.length;
  }

  // 第 2 轮: central header (跟 v0.5 风格一致)
  const centralHeaders: Buffer[] = [];
  for (const m of metas) {
    const nameBuf = Buffer.from(m.name, "utf8");
    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(8, 10); // compression
    central.writeUInt16LE(0, 12); // mod time
    central.writeUInt16LE(0, 14); // mod date
    central.writeUInt32LE(m.crc32, 16);
    central.writeUInt32LE(m.csize, 20);   // compressed size
    central.writeUInt32LE(m.size, 24);    // uncompressed size
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(m.offset, 42);
    nameBuf.copy(central, 46);

    centralHeaders.push(central);
  }

  // EOCD (22 bytes)
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(
    centralHeaders.reduce((s, b) => s + b.length, 0),
    12
  );
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localHeaders, ...centralHeaders, eocd]);
}

export async function POST(req: NextRequest) {
  let user;
  try { user = requireUser(req); } catch (e) { const authErr = authErrorResponse(e); if (authErr) return NextResponse.json(authErr.body, { status: authErr.status }); throw e; }

  let body: { candidateIds?: string[]; fields?: string[] };
  try { body = await req.json(); }
  catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }

  const candidateIds = Array.isArray(body.candidateIds) ? body.candidateIds.filter((id) => typeof id === "string" && id.length > 0) : [];
  const fields = Array.isArray(body.fields) && body.fields.length > 0
    ? body.fields.filter((f) => VALID_FIELDS.includes(f as any))
    : DEFAULT_FIELDS;

  if (candidateIds.length === 0) {
    return NextResponse.json({ error: "candidateIds_empty", message: "请至少选择 1 个候选人" }, { status: 400 });
  }
  if (candidateIds.length > 200) {
    return NextResponse.json({ error: "too_many", message: "单次最多批量 200 个候选人" }, { status: 400 });
  }
  if (fields.length === 0) {
    return NextResponse.json({ error: "no_valid_fields", message: `fields 必须是 ${VALID_FIELDS.join("/")} 之一, 收到空` }, { status: 400 });
  }

  try {
    // 范围限制: advisor/leader/boss 只能导出自己 scope 内候选人
    const scopedIds = await getScopedUserIds(user.id);
    const where: any = { id: { in: candidateIds } };
    if (scopedIds) {
      where.ownerId = { in: scopedIds };
    }

    // 一次查所有候选人 (含 owner name 关联)
    const candidates = await prisma.candidate.findMany({
      where,
      include: { owner: { select: { id: true, name: true } } },
      orderBy: { createdAt: "desc" },
    });

    // 拼 CSV (含 UTF-8 BOM, Excel 兼容)
    const headerRow = fields.map((f) => csvEscape(FIELD_LABELS[f] || f)).join(",");
    const dataRows = candidates.map((c) => {
      return fields.map((f) => {
        let v: any = "";
        switch (f) {
          case "name": v = c.name; break;
          case "currentCompany": v = c.currentCompany; break;
          case "currentPosition": v = c.currentPosition; break;
          case "currentLevel": v = c.currentLevel; break;
          case "location": v = c.location; break;
          case "phone": v = c.phone; break;
          case "email": v = c.email; break;
          case "expectedSalary": v = c.expectedSalary; break;
          case "status": v = c.status; break;
          case "tags": v = tagsForExport(c.tags); break;
          case "ownerName": v = c.owner?.name; break;
          case "createdAt": v = c.createdAt instanceof Date ? c.createdAt.toISOString() : c.createdAt; break;
        }
        return csvEscape(v);
      }).join(",");
    });
    const csv = "\uFEFF" + [headerRow, ...dataRows].join("\n");

    // 打包成 zip
    const zipBytes = buildZip([{ name: "candidates.csv", content: csv }]);

    // 文件名: 批量候选人-{N}-{timestamp}.zip
    const now = new Date();
    const ts = now.getFullYear().toString() +
      String(now.getMonth() + 1).padStart(2, "0") +
      String(now.getDate()).padStart(2, "0") + "-" +
      String(now.getHours()).padStart(2, "0") +
      String(now.getMinutes()).padStart(2, "0");
    const filename = `批量候选人-${candidates.length}-${ts}.zip`;

    return new NextResponse(Buffer.from(zipBytes), {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
        "X-Export-Count": String(candidates.length),
        "X-Export-Fields": fields.join(","),
      },
    });
  } catch (e: any) {
    console.error("[api/candidate/batch-export] 失败:", e);
    return NextResponse.json(
      { error: "internal_error", message: "服务器内部错误, 请稍后重试; 详情见服务端日志" },
      { status: 500 }
    );
  }
}
