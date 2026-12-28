// AI Hunter · AES-256-GCM 加密工具 (v1+ LLM 面板)
// 用途: 加密 LLMKey.keyCipher (API Key 存 DB)
// 决策: 维护者 2026-07-14 14:16 选 A+A (AES-256-GCM + 只 admin 能改)

import { createCipheriv, createDecipheriv, randomBytes } from "crypto";

function getKey(): Buffer {
  const k = process.env.LLM_KEY_ENCRYPTION_KEY;
  if (!k) {
    throw new Error(
      "LLM_KEY_ENCRYPTION_KEY 未设置. 生成: node -e \"console.log(require('crypto').randomBytes(32).toString('base64'))\""
    );
  }
  const buf = Buffer.from(k, "base64");
  if (buf.length !== 32) {
    throw new Error(`LLM_KEY_ENCRYPTION_KEY 必须是 32 字节 base64 (当前 ${buf.length} 字节)`);
  }
  return buf;
}

/**
 * 加密 (输出 base64)
 * 格式: [iv 12B][authTag 16B][ciphertext]
 */
export function encrypt(plaintext: string): string {
  const key = getKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString("base64");
}

/**
 * 解密
 */
export function decrypt(cipherBase64: string): string {
  const key = getKey();
  const data = Buffer.from(cipherBase64, "base64");
  if (data.length < 28) {
    throw new Error("密文格式错误 (太短)");
  }
  const iv = data.subarray(0, 12);
  const tag = data.subarray(12, 28);
  const encrypted = data.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
}

/**
 * Key 提示 (只显示后 4 位)
 * "sk-cp-T_l2-...KeUiiJA" -> "sk-cp-...KeUiiJA"
 */
export function getKeyHint(apiKey: string): string {
  if (apiKey.length <= 8) return "****";
  return apiKey.substring(0, 6) + "..." + apiKey.substring(apiKey.length - 4);
}
