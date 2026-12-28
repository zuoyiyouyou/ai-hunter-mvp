// AI Hunter · Storage Adapter (v0.7.31 新增)
// 接口抽象, 让 v0.7.32 切腾讯云 COS 时业务代码无感
//
// v0.7.31 实现: LocalStorageAdapter (本地 fs, /opt/ai-hunter/uploads/{candidateId}/{type}-{ts}-{filename})
// v0.7.32 计划: TxCosStorageAdapter (cos-nodejs-sdk-v5, 同 region 内网免费, 跟 v0.7.32 远程 backup 一起做)
//
// 接口:
//   - put(key, buffer, mime) → { url }  // 写
//   - get(key) → Buffer                  // 读
//   - delete(key) → void                 // 删
//   - exists(key) → boolean              // 查
//
// key 格式约定: "{candidateId}/{type}-{timestamp}-{filename}"
//   例: "c-3/resume-1721745000000-示例候选人-AI应用负责人.pdf"

import { promises as fs } from "node:fs";
import path from "node:path";

export interface StorageAdapter {
  readonly backend: "local" | "cos";
  put(key: string, data: Buffer, mimeType?: string): Promise<{ url: string; key: string; sizeBytes: number }>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}

// ============== 本地 fs 实现 (v0.7.31 MVP) ==============

const UPLOAD_ROOT = process.env.AI_HUNTER_UPLOAD_DIR
  || (process.env.NODE_ENV === "production" ? "/opt/ai-hunter/uploads" : `${process.cwd()}/.uploads`);

export class LocalStorageAdapter implements StorageAdapter {
  readonly backend = "local" as const;

  private resolveSafe(key: string): string {
    // 防御: 防止 ../ 跳出 upload 根目录
    const safe = key.replace(/\.\./g, "_").replace(/^\/+/, "");
    const full = path.join(UPLOAD_ROOT, safe);
    if (!full.startsWith(UPLOAD_ROOT)) {
      throw new Error(`storage_key_escape: ${key}`);
    }
    return full;
  }

  async put(key: string, data: Buffer, _mimeType?: string) {
    const full = this.resolveSafe(key);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, data);
    return { url: `/api/files/${key}`, key, sizeBytes: data.length };
  }

  async get(key: string): Promise<Buffer> {
    const full = this.resolveSafe(key);
    return await fs.readFile(full);
  }

  async delete(key: string): Promise<void> {
    const full = this.resolveSafe(key);
    try {
      await fs.unlink(full);
    } catch (e: any) {
      if (e?.code !== "ENOENT") throw e;
    }
  }

  async exists(key: string): Promise<boolean> {
    const full = this.resolveSafe(key);
    try {
      await fs.access(full);
      return true;
    } catch {
      return false;
    }
  }
}

// ============== 单例 ==============

let _storage: StorageAdapter | null = null;

export function getStorage(): StorageAdapter {
  if (!_storage) {
    const backend = process.env.AI_HUNTER_STORAGE_BACKEND || "local";
    if (backend === "cos") {
      // v0.7.32+: 切 TxCosStorageAdapter
      // const { TxCosStorageAdapter } = await import("./storage-cos");
      // _storage = new TxCosStorageAdapter({...});
      throw new Error("COS storage not yet implemented (planned v0.7.32)");
    }
    _storage = new LocalStorageAdapter();
  }
  return _storage;
}

/** 构造 storage key, 用于 API 上传/下载时 */
export function buildAttachmentKey(candidateId: string, type: string, originalFilename: string): string {
  const ts = Date.now();
  const safe = originalFilename.replace(/[^\w\u4e00-\u9fa5.\-]/g, "_").slice(0, 80);
  return `${candidateId}/${type}-${ts}-${safe}`;
}
