"use client";

// AI Hunter · 候选人页「导入简历」栏 (2026-12-18 三次改版)
//
// 维护者 12-18 连续三条反馈:
//   1) 批量入口太隐蔽 → 挪到标题下方做成蓝底导入栏 (见 op 历史);
//   2) 蓝底后仍说"还是难找" → 蓝底 + 左侧蓝边条 + 蓝色标题 + 蓝图标;
//   3) "单份和多份录入切换过程及界面有些乱" →
//      上一版两个组件各自开合: 点开一个另一个不收、两个同时撑开把栏撑得很高;
//      收起按钮一个叫「收起」一个叫「关闭」; 卡片标题一个「批量导入简历」一个「录入候选人」;
//      展开后两个入口位置还会随内容重新换行跳动。
//   → 本版统一成**两个页签** (批量导入简历 / 录入简历) + 下方一个面板区:
//     · 同一时间只显示一个面板; 再点当前页签收起;
//     · 两个面板都常驻 (display 切换保活), 切换不丢批量表格 / 单份已粘贴文本;
//     · 页签固定在栏头, 展开收起身位不动, 只有一个「收起」说法;
//     · 两个面板共用 import-panel-styles 同一套卡片壳/标题栏/拖拽区/选文件按钮
//       (同日第四轮: 维护者"界面不太统一, 体验就割裂" → 去掉单份面板那块额外蓝色提示条,
//        两边统一成同一套视觉)。
//
// 对外: defaultOpen (?import=batch 从工作台快捷入口进来直达展开批量页签)。

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ds";
import { BatchResumeImport } from "./BatchResumeImport";
import { ImportResumeCard } from "./ImportResumeCard";
import { BATCH_IMPORT_EVENT } from "@/lib/batch-import-event";

type Mode = "closed" | "batch" | "single";

export function ResumeImportBar({ defaultOpen, defaultSingle }: { defaultOpen?: boolean; defaultSingle?: boolean }) {
  const router = useRouter();
  // 2026-12-23: 首页「录入简历」带 ?import=single → defaultSingle 直接展开单份面板
  const [mode, setMode] = useState<Mode>(defaultSingle ? "single" : defaultOpen ? "batch" : "closed");
  const [batchCount, setBatchCount] = useState(0);

  // 入库成功后自动刷新候选人列表 (2026-12-18):
  //   候选人页是 server component, 列表由服务端 prisma 查好后传给 CandidatesFilter;
  //   子组件入库成功只回调 onImported, 不接线的话页面数据不会变, 要手动刷新浏览器。
  //   批量导入是逐条 POST /api/extension/ingest 逐条回调 —— 这里用 trailing debounce
  //   合并连续回调, 最后一条成功后一定会再触发一次 router.refresh()。
  //   router.refresh() 会保留客户端组件状态 (批量表格进度 / 单份已粘贴文本), 不要整页硬刷新。
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleRefresh = useCallback(() => {
    if (refreshTimer.current) clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(() => {
      refreshTimer.current = null;
      router.refresh();
    }, 300);
  }, [router]);
  const handleImported = useCallback(
    (_id?: string) => {
      scheduleRefresh();
    },
    [scheduleRefresh],
  );

  // 单份卡片里拖入/选择多份文件时会派发 BATCH_IMPORT_EVENT → 自动切到批量页签
  useEffect(() => {
    const onBatch = () => setMode("batch");
    window.addEventListener(BATCH_IMPORT_EVENT, onBatch);
    return () => window.removeEventListener(BATCH_IMPORT_EVENT, onBatch);
  }, []);


  // 卸载时清掉尚未触发的刷新定时器
  useEffect(() => {
    return () => {
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
    };
  }, []);

  const tabStyle = (active: boolean): React.CSSProperties => ({
    display: "flex",
    alignItems: "center",
    gap: 8,
    padding: "10px 14px",
    height: "auto",
    whiteSpace: "normal",
    textAlign: "left",
    border: `1.5px solid ${active ? "var(--ds-accent)" : "var(--ds-accent-line)"}`,
    borderRadius: "var(--ds-r-lg)",
    background: active ? "var(--ds-accent)" : "var(--ds-surface)",
    color: active ? "var(--ds-on-accent)" : "var(--ds-text-1)",
    cursor: "pointer",
  });

  return (
    <div
      aria-label="导入简历"
      className="uim-rib-root"
    >
      <div className="uim-rib-head">
        <div className="uim-rib-headmain">
          <div className="uim-rib-titlewrap">
            <span
              aria-hidden
              className="uim-rib-icon"
            >
              ⇉
            </span>
            <span className="uim-rib-title">导入简历</span>
          </div>
          <div className="uim-rib-sub">
            一批简历用「批量导入简历」；只有一份用「录入简历」
          </div>
        </div>

        <div role="tablist" aria-label="简历录入方式" className="uim-rib-tabs">
          <Button
            type="button"
            role="tab"
            aria-selected={mode === "batch"}
            onClick={() => setMode(mode === "batch" ? "closed" : "batch")}
            style={tabStyle(mode === "batch")}
            title={mode === "batch" ? "再点一次收起" : "点开批量导入"}
          >
            <span className="uim-rib-tabicon">⇉</span>
            <span className="uim-rib-tabbody">
              <span className="uim-rib-tabtitle uim-rib-tabtitle--bold">批量导入简历</span>
              <span
                className="uim-rib-tabdesc"
                style={{
                  color: mode === "batch" ? "var(--ds-on-accent)" : "var(--ds-text-3)",
                }}
              >
                {batchCount > 0
                  ? `已添加 ${batchCount} 份 · 点此查看/继续追加`
                  : "一次最多 20 份 · 可多选 · 每次 ≤9MB"}
              </span>
            </span>
          </Button>
          <Button
            type="button"
            role="tab"
            aria-selected={mode === "single"}
            onClick={() => setMode(mode === "single" ? "closed" : "single")}
            style={tabStyle(mode === "single")}
            title={mode === "single" ? "再点一次收起" : "点开单份录入"}
          >
            <span className="uim-rib-tabicon">+</span>
            <span className="uim-rib-tabbody">
              <span className="uim-rib-tabtitle" style={{ fontWeight: mode === "single" ? 700 : 600 }}>录入简历</span>
              <span
                className="uim-rib-tabdesc"
                style={{
                  color: mode === "single" ? "var(--ds-on-accent)" : "var(--ds-text-3)",
                }}
              >
                单份 · 拖文件或粘贴文本
              </span>
            </span>
          </Button>
        </div>
      </div>

      {/* 两个面板都常驻, 只切 display —— 切换不丢批量表格进度 / 单份已粘贴内容 */}
      <div className="uim-rib-panel" style={{ display: mode === "batch" ? "block" : "none" }}>
        <BatchResumeImport
          inline
          hideLauncher
          controlledOpen={mode === "batch"}
          onRequestOpenChange={(o) => setMode(o ? "batch" : "closed")}
          onCountChange={setBatchCount}
          onImported={handleImported}
        />
      </div>
      <div className="uim-rib-panel" style={{ display: mode === "single" ? "block" : "none" }}>
        <ImportResumeCard
          inline
          hideLauncher
          controlledOpen={mode === "single"}
          onRequestOpenChange={(o) => setMode(o ? "single" : "closed")}
          onImported={handleImported}
        />
      </div>
    </div>
  );
}
