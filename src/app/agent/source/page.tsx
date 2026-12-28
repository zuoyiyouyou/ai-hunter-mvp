// AI Hunter · AI 寻源总览页
//
// 路径: /agent/source
//
// 功能:
//   1. 显示 AI 寻源能力说明 + 使用指南
//   2. 项目选择下拉, 选定后跳到 /projects/[id]/source
//   3. mac 端 CLI 集成说明 (boss-source.sh + liepin-source.sh)
//   4. 上传 JSON 文件 (老板手动操作, 兜底方案)
//
// 设计: 设计系统 v2 —— PageHeader + Card + Select + Button

"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { PageHeader, Card, CardHeader, CardBody, Select, Button } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import { PROJECT_STAGE_LABEL, labelOf } from "@/lib/labels";

interface Project {
  id: string;
  title: string;
  clientName: string | null;
  status: string;
  stage: string;
  priority: string;
}

export default function SourcingOverviewPage() {
  const router = useRouter();
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch("/api/advisor/projects")
      .then((r) => r.json())
      .then((d) => {
        if (d.ok && Array.isArray(d.items)) {
          setProjects(d.items);
        }
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const goToProject = () => {
    if (selectedProjectId) {
      router.push(`/projects/${selectedProjectId}/source`);
    }
  };

  return (
    <div className="ai-page">
      <PageHeader
        title="AI 寻源"
        description="Boss / 猎聘 自动入库 · 支持 mac 端命令行自动运行, 服务端负责 AI 解析与入库"
      />

      <div className="ai-stack">
        {/* 项目选择 */}
        <Card>
          <CardHeader title="选择项目" />
          <CardBody>
            <p className="ai-sub src-mb-4" >
              选定项目后,寻源结果会自动关联到该项目。
            </p>
            <div className="ai-row">
              <div className="src-select-cell">
                <Select
                  value={selectedProjectId}
                  onChange={(e) => setSelectedProjectId(e.target.value)}
                  options={[
                    { value: "", label: loading ? "加载中..." : "-- 选择项目 --" },
                    ...projects.map((p) => ({
                      value: p.id,
                      label: `${p.title}${p.clientName ? ` · ${p.clientName}` : ""} (${labelOf(PROJECT_STAGE_LABEL, p.stage)})`,
                    })),
                  ]}
                />
              </div>
              <Button
                variant="primary"
                onClick={goToProject}
                disabled={!selectedProjectId}
                icon={<Icon name="chevron-right" size={16} />}
              >
                进入项目寻源
              </Button>
            </div>
          </CardBody>
        </Card>

        {/* 3 种使用方式 */}
        <div className="ai-grid ai-grid--3">
          <Card>
            <CardBody>
              <div className="src-step-num">1</div>
              <h3 className="src-step-title">网页触发</h3>
              <p className="ai-sub src-step-desc" >
                在 <Link href="/agent/source" className="ai-link">项目页</Link> 上传候选人 JSON (粘贴或拖文件),
                一键入库 + 实时进度 + 飞书通知回执。
              </p>
            </CardBody>
          </Card>

          <Card>
            <CardBody>
              <div className="src-step-num">2</div>
              <h3 className="src-step-title">mac 端命令行 (推荐)</h3>
              <p className="ai-sub src-step-desc" >
                在 mac 端跑 <code className="ai-code">boss-source.sh</code> 或{" "}
                <code className="ai-code">liepin-source.sh</code>, 自动解析并提交, 进度可实时查看。
              </p>
            </CardBody>
          </Card>

          <Card>
            <CardBody>
              <div className="src-step-num">3</div>
              <h3 className="src-step-title">飞书 IM 触发 (规划中)</h3>
              <p className="ai-sub src-step-desc" >
                飞书私聊小有「寻源 美团 P7」→ 自动发起寻源并推送结果卡片。
              </p>
            </CardBody>
          </Card>
        </div>

        {/* CLI 使用说明 */}
        <Card>
          <CardHeader title="mac 端命令行使用说明" />
          <CardBody>
            <p className="ai-sub src-mb-4" >
              mac 端已装好 <code className="ai-code">boss</code> + <code className="ai-code">liepin</code> 命令,
              跑下面的脚本即可触发 AI 寻源。
            </p>

            <h3 className="src-sec-h3">Boss 寻源</h3>
            <pre className="ai-pre">
{`# 推荐列表 (无关键词)
PROJECT_ID=proj-xxx ./boss-source.sh

# 关键词搜索
PROJECT_ID=proj-xxx ./boss-source.sh "美团 P7"

# 启用 AI 评估
PROJECT_ID=proj-xxx ./boss-source.sh "美团 P7" --evaluate`}
            </pre>

            <h3 className="src-sec-h3 src-sec-h3--spaced">猎聘寻源</h3>
            <pre className="ai-pre">
{`# 推荐列表
PROJECT_ID=proj-xxx ./liepin-source.sh

# 关键词 + 城市 + 经验
PROJECT_ID=proj-xxx ./liepin-source.sh "前端" "北京" "3-5年"`}
            </pre>

            <p className="ai-sub src-note" >
              前置条件: mac 端已完成登录 (boss login / liepin login), 并保持登录状态。
            </p>
          </CardBody>
        </Card>

        {/* 数据流 */}
        <Card>
          <CardHeader title="数据流" />
          <CardBody>
            <ol className="src-steps-list">
              <li>mac 端命令行跑出候选人列表 (Boss / 猎聘)</li>
              <li>脚本把结果整理成标准候选人 JSON</li>
              <li>提交到服务端寻源服务</li>
              <li>服务端逐个解析简历文本 (每个约 25 秒)</li>
              <li>去重后写入候选人库, 并挂到所选项目下 (阶段: 已寻访)</li>
              <li>可选: 生成 AI 推荐评估</li>
              <li>完成后推送飞书结果卡片给老板</li>
            </ol>
          </CardBody>
        </Card>

        {/* 限制 + 后续 */}
        <Card>
          <CardHeader title="限制 + 后续" />
          <CardBody>
            <ul className="src-limits-list">
              <li>单次最多 50 个候选人 (逐个解析, 每个约 25 秒, 50 个约 20 分钟)</li>
              <li>命令行需在 mac 端保留浏览器登录状态</li>
              <li>Boss 侧打招呼有次数限制, 寻源本身不消耗次数</li>
              <li>任务进度保留 1 小时, 完成后写入沟通记录留档</li>
              <li>后续支持打招呼与邀约话术</li>
              <li>后续支持自动跟进</li>
            </ul>
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
