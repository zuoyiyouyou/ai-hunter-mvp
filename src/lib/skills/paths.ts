// AI Hunter · 导入 skill 存储路径
//
// 存储布局: <AI_HUNTER_SKILLS_DIR>/<name>/SKILL.md (+ references/...)
// 清单:     <AI_HUNTER_SKILLS_DIR>/.index.json (不用数据库, 部署只跑 prisma generate)
//
// 路径口径对齐 src/lib/storage.ts 的 UPLOAD_ROOT:
//   - 生产环境 WorkingDirectory 是 /opt/ai-hunter, 默认落到 /opt/ai-hunter/data/skills
//   - 本地开发落到 <cwd>/data/skills
//   - AI_HUNTER_SKILLS_DIR 可覆盖 (测试指向临时目录)
// 注意: 每次调用时读取 env, 便于测试动态切换目录。

import path from "node:path";

/** 清单文件名 (放在导入目录根下) */
export const SKILL_MANIFEST_FILENAME = ".index.json";

/** 导入 skill 根目录 (按需由调用方 mkdir) */
export function getImportedSkillsDir(): string {
  return (
    process.env.AI_HUNTER_SKILLS_DIR ||
    (process.env.NODE_ENV === "production"
      ? "/opt/ai-hunter/data/skills"
      : path.join(process.cwd(), "data", "skills"))
  );
}
