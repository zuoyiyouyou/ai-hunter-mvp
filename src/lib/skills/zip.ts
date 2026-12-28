// AI Hunter · 最小 ZIP 读取器 (纯函数, 不依赖 npm 包)
//
// 只用 node:zlib 的 inflateRawSync:
//   - 支持 method 0 (stored) 与 method 8 (deflate)
//   - 拒绝其他压缩方式 / 加密条目
//   - 解压前先校验条目数上限与总解压后大小上限 (防 zip bomb):
//       条目 ≤ 100, 总解压大小 ≤ 1MB
//
// 只用于读取 admin 上传的 skill 包 (SKILL.md + 文本参考文件), 不写盘、不执行。

import { inflateRawSync } from "node:zlib";

export const ZIP_MAX_ENTRIES = 100;
export const ZIP_MAX_TOTAL_UNCOMPRESSED_BYTES = 1024 * 1024; // 1MB

export type ZipErrorCode =
  | "invalid_zip"
  | "zip_too_many_entries"
  | "zip_too_large"
  | "zip_encrypted"
  | "zip_unsupported_method";

export class ZipError extends Error {
  code: ZipErrorCode;
  constructor(code: ZipErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = "ZipError";
  }
}

export interface ZipEntry {
  path: string;
  data: Buffer;
}

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

export interface ExtractZipOptions {
  maxEntries?: number;
  maxTotalBytes?: number;
}

/**
 * 解析 ZIP buffer, 返回文件条目 [{ path, data }]
 * 目录条目 (以 / 结尾) 会被跳过
 */
export function extractZipEntries(buffer: Buffer, opts: ExtractZipOptions = {}): ZipEntry[] {
  const maxEntries = opts.maxEntries ?? ZIP_MAX_ENTRIES;
  const maxTotalBytes = opts.maxTotalBytes ?? ZIP_MAX_TOTAL_UNCOMPRESSED_BYTES;

  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw new ZipError("invalid_zip", "不是有效的 ZIP 文件（文件过小）");
  }

  // 1. 从尾部向前找 EOCD (注释最长 65535, 所以最多回扫 65557 字节)
  const minPos = Math.max(0, buffer.length - 65557);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= minPos; i--) {
    if (buffer.readUInt32LE(i) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) {
    throw new ZipError("invalid_zip", "不是有效的 ZIP 文件（找不到中央目录结束标记）");
  }

  const totalEntries = buffer.readUInt16LE(eocd + 10);
  const cdSize = buffer.readUInt32LE(eocd + 12);
  const cdOffset = buffer.readUInt32LE(eocd + 16);

  // 2. 解压前先卡条目数上限
  if (totalEntries > maxEntries) {
    throw new ZipError("zip_too_many_entries", `ZIP 条目数 ${totalEntries} 超过上限 ${maxEntries}`);
  }
  if (cdOffset + cdSize > buffer.length) {
    throw new ZipError("invalid_zip", "ZIP 中央目录位置非法");
  }

  const entries: ZipEntry[] = [];
  let totalUncompressed = 0;
  let ptr = cdOffset;

  // 3. 逐条解析中央目录
  for (let i = 0; i < totalEntries; i++) {
    if (ptr + 46 > buffer.length || buffer.readUInt32LE(ptr) !== SIG_CENTRAL) {
      throw new ZipError("invalid_zip", "ZIP 中央目录损坏");
    }
    const flags = buffer.readUInt16LE(ptr + 8);
    const method = buffer.readUInt16LE(ptr + 10);
    const compSize = buffer.readUInt32LE(ptr + 20);
    const uncompSize = buffer.readUInt32LE(ptr + 24);
    const nameLen = buffer.readUInt16LE(ptr + 28);
    const extraLen = buffer.readUInt16LE(ptr + 30);
    const commentLen = buffer.readUInt16LE(ptr + 32);
    const localOffset = buffer.readUInt32LE(ptr + 42);

    if (ptr + 46 + nameLen + extraLen + commentLen > buffer.length) {
      throw new ZipError("invalid_zip", "ZIP 中央目录条目越界");
    }
    const name = buffer.subarray(ptr + 46, ptr + 46 + nameLen).toString("utf-8");
    ptr += 46 + nameLen + extraLen + commentLen;

    // 加密条目: flag bit 0
    if (flags & 0x1) {
      throw new ZipError("zip_encrypted", "不支持加密的 ZIP 条目");
    }
    if (method !== 0 && method !== 8) {
      throw new ZipError("zip_unsupported_method", `不支持压缩方式 ${method}（仅支持 stored 与 deflate）`);
    }
    // 目录条目跳过
    if (name.endsWith("/")) continue;

    // 4. 解压前按声明大小预检总量 (防 zip bomb)
    if (uncompSize > maxTotalBytes - totalUncompressed) {
      throw new ZipError(
        "zip_too_large",
        `ZIP 解压后总大小超过上限 ${Math.round(maxTotalBytes / 1024)}KB`,
      );
    }

    // 5. 读本地文件头, 定位数据区
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== SIG_LOCAL) {
      throw new ZipError("invalid_zip", "ZIP 本地文件头损坏");
    }
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compSize > buffer.length) {
      throw new ZipError("invalid_zip", "ZIP 文件数据越界");
    }
    const compressed = buffer.subarray(dataStart, dataStart + compSize);

    // 6. 解压 (stored 直接拷贝; deflate 用 inflateRawSync 并限制最大输出)
    let data: Buffer;
    if (method === 0) {
      if (compressed.length > maxTotalBytes - totalUncompressed) {
        throw new ZipError(
          "zip_too_large",
          `ZIP 解压后总大小超过上限 ${Math.round(maxTotalBytes / 1024)}KB`,
        );
      }
      data = Buffer.from(compressed);
    } else {
      const remaining = Math.max(maxTotalBytes - totalUncompressed, 1);
      try {
        data = inflateRawSync(compressed, { maxOutputLength: remaining });
      } catch (e: any) {
        if (
          e?.code === "ERR_BUFFER_TOO_LARGE" ||
          /maxOutputLength|Cannot create a Buffer larger/i.test(String(e?.message || ""))
        ) {
          throw new ZipError(
            "zip_too_large",
            `ZIP 解压后总大小超过上限 ${Math.round(maxTotalBytes / 1024)}KB`,
          );
        }
        throw new ZipError("invalid_zip", `ZIP 数据解压失败: ${e?.message || e}`);
      }
    }

    totalUncompressed += data.length;
    if (totalUncompressed > maxTotalBytes) {
      throw new ZipError(
        "zip_too_large",
        `ZIP 解压后总大小超过上限 ${Math.round(maxTotalBytes / 1024)}KB`,
      );
    }

    entries.push({ path: name, data });
  }

  return entries;
}
