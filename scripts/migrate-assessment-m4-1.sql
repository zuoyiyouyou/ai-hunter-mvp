-- M4 阶段二 M4-1 寻源 Agent 加 profileMatch: 加 4 个 demo Assessment (5 维评分)
-- 维护者 8/17 17:46 拍板 M4 阶段二 + D-12 refactor 现在做
-- 4 个 demo 候选人来自 D-87 实战真目标 db prisma/prisma/dev.db (8/3 demo 阶段)
-- 5 维评分:
--   - 跨WS测试候选人 (高级测试 @ 腾讯): skill=85, exp=80, tech=75, edu=70, pot=90 → overall=80
--   - 其他工作区-李明 (后端开发 @ 美团): skill=45, exp=60, tech=50, edu=70, pot=55 → overall=56
--   - 测试候选人-王芳 (前端架构师 @ 字节跳动): skill=90, exp=95, tech=92, edu=85, pot=88 → overall=90
--   - 测试候选人-张伟 (高级工程师 @ 蚂蚁集团): skill=60, exp=55, tech=65, edu=80, pot=60 → overall=64
--
-- projectId: 用 proj-test-001 (8/3 demo 阶段建的项目 "蚂蚁集团·高级Java工程师")

INSERT INTO Assessment (id, candidateId, projectId, skillMatchScore, experienceMatchScore, techDepthScore, educationScore, potentialScore, overallScore, recommendationLevel, matchBreakdown, keySignalHits, redFlagHits, strengths, weaknesses, createdAt)
VALUES
  -- 跨WS测试候选人 (高级测试 @ 腾讯) - 80 分, profileMatch 高
  ('asm-demo-001', 'cand-cross-ws-e2e', 'proj-test-001', 85, 80, 75, 70, 90, 80, 'S',
   '{"strengths":["高并发测试经验","熟悉字节技术栈"],"weaknesses":["管理经验少"]}',
   '["字节前员工","高并发实战","测试架构设计"]',
   '["职级落差(测试 vs 高级Java)"]',
   '["字节前员工","高并发实战","测试架构设计"]',
   '["管理经验少"]',
   datetime('now')),

  -- 其他工作区-李明 (后端开发 @ 美团) - 56 分, profileMatch 中
  ('asm-demo-002', 'cand-journal-test-003', 'proj-test-001', 45, 60, 50, 70, 55, 56, 'B',
   '{"strengths":["稳定性强"],"weaknesses":["技能不匹配"]}',
   '["大厂背景","本科"]',
   '["后端开发 vs Java 高级工程师技能不匹配"]',
   '["大厂背景","稳定"]',
   '["技能匹配度低"]',
   datetime('now')),

  -- 测试候选人-王芳 (前端架构师 @ 字节跳动) - 90 分, profileMatch 极高
  ('asm-demo-003', 'cand-journal-test-002', 'proj-test-001', 90, 95, 92, 85, 88, 90, 'S',
   '{"strengths":["字节技术栈","前端架构经验","潜力大"],"weaknesses":["跨栈经验"]}',
   '["字节核心员工","前端架构师","微服务经验"]',
   '["前端 vs 后端"]',
   '["字节核心员工","前端架构师","微服务经验"]',
   '["前端 vs 后端 跨栈"]',
   datetime('now')),

  -- 测试候选人-张伟 (高级工程师 @ 蚂蚁集团) - 64 分, profileMatch 中
  ('asm-demo-004', 'cand-journal-test-001', 'proj-test-001', 60, 55, 65, 80, 60, 64, 'B',
   '{"strengths":["蚂蚁背景","本科"],"weaknesses":["技术深度不足"]}',
   '["蚂蚁集团","高并发","本科"]',
   '["技术深度匹配度低"]',
   '["蚂蚁集团","高并发","本科"]',
   '["技术深度匹配度低"]',
   datetime('now'));

-- D-67 铁律: prisma 4.16.2 db push 假 sync bug, 手动 SQL migration 必跑
-- lh 端 B 方案 deploy 跑这个 SQL (跟 v1.1 同一套)
