"use client";

// AI Hunter · /advisor/candidates 客户端筛选器 (v0.7.50 系统化)
// 升级内容 (借鉴同类系统 + 80% 借鉴 + 20% 创新):
//   - 2 栏布局: 左侧 200px sticky 分组树 + 右侧主区 (10 维筛选 + 表格)
//   - 10 维筛选面板 (同类系统的 chips 样式):
//     全部 / 姓名 / 公司 / 职位 / 地区 / 行业 / 职能 / 学历 / 简历推荐 / 客户面试 / 项目阶段
//   - chips 蓝色限位 (active = --ds-accent)
//   - 表格借鉴同类系统: 列排序 ↓ + row hover + 样本数据 tag + 状态徽章
//   - 收藏快捷按钮 (toggle favorite, 保留 v0.7.28)

import { useState, useMemo, useCallback, useEffect } from "react";
import { useRouter } from "next/navigation";

import { Button, Tag } from "@/components/ds";
import type { TagTone } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";

import { BatchOwnerModal, BatchTagsModal } from "./BatchModals";
// 2026-12-28 品聘借鉴 第 1 项: 快捷分类 / 收藏夹 / 状态三语义 / 布尔检索
import {
  QUICK_CATEGORIES,
  matchesQuickCategory,
  STATUS_SEMANTIC_MODES,
  matchesStatusSemantics,
  SHARE_SCOPE_LABEL,
  normalizeShareScope,
  collectFolderDescendantIds,
  type StatusSemanticMode,
  type QuickCategoryKey,
} from "./candidate-list-utils";
import { matchesCandidateQuery } from "@/lib/candidate-search-syntax";
// 2026-12-14 (维护者): 列表页补「加入项目」操作列
import { AddToProjectButton } from "@/components/AddToProjectButton";
import { BatchAddToProjectButton } from "@/components/BatchAddToProjectButton";
// 2026-12-29 品聘借鉴: 鼠标悬浮到候选人姓名 → 右侧滑出候选人详情面板 (不用点击)
import { CandidatePreviewPanel } from "@/components/CandidatePreviewPanel";

interface Candidate {
  id: string;
  name: string;
  currentPosition?: string;
  currentCompany?: string;
  currentLevel?: string;
  totalWorkYears?: number | null;
  expectedSalary?: string;
  location?: string;
  active?: boolean;
  lastContact?: string;
  age?: number | null;
  status?: string;
  favorite?: boolean;
  tags?: string[];
  /** 岗位适配分 (仅在按项目筛选时由服务端算好带入, 见 /advisor/candidates/page.tsx) */
  fitScore?: number | null;
  /** 适配结论文字, 作为 tooltip */
  fitVerdict?: string | null;
  /** 拥有者 id (用于「我的候选人」分组与拥有者列) */
  ownerId?: string;
  /** 拥有者姓名 (服务端按 ownerId 查 User.name 带入) */
  ownerName?: string;
  /** 2026-12-28 品聘借鉴: 我最近一次打开详情页的时间 (ISO) —— 我的最近浏览 */
  viewedAt?: string | null;
  /** 状态历史集合 (当前 + 流程/面试/Offer/入职推断) —— 状态三语义「所有」 */
  statusHistory?: string[];
  /** 我操作过的状态集合 —— 状态三语义「自己操作」 */
  statusByMe?: string[];
  /** 存在我发起且进行中的推荐 */
  recommendByMe?: boolean;
  /** 存在我作为面试官或 KPI 归属的面试 */
  interviewByMe?: boolean;
  /** 看机会信号且近 60 天内更新过 */
  open60d?: boolean;
}

/** 收藏夹 (服务端 favorites-server 带入: 已按父子顺序摊平) */
interface FavoriteFolderProp {
  id: string;
  name: string;
  ownerId: string;
  ownerName?: string;
  parentId: string | null;
  shareScope: string;
  itemCount: number;
  candidateIds: string[];
  isOwner?: boolean;
  depth?: number;
}

const STATUS_LABELS: Record<string, { label: string; tone: TagTone }> = {
  active:        { label: "在库",     tone: "ok" },
  passive:       { label: "看机会",   tone: "info" },
  interviewing:  { label: "面试中",   tone: "accent" },
  offered:       { label: "已 Offer", tone: "warn" },
  placed:        { label: "已入职",   tone: "ok" },
  archived:      { label: "归档",     tone: "neutral" },
};

// v0.7.50 借鉴同类系统: 地区 chips
const REGIONS = ["不限", "上海", "北京", "广州", "苏州", "杭州", "深圳", "成都", "武汉", "其他"];

interface Props {
  candidates: Candidate[];
  /** 当前登录用户 id (用于「我的候选人」分组与拥有者判定) */
  currentUserId?: string;
  /** 2026-12-28 品聘借鉴: 可见收藏夹 (自己的 + 共享的) */
  folders?: FavoriteFolderProp[];
}

export default function CandidatesFilter({ candidates, currentUserId, folders: foldersProp }: Props) {
  const router = useRouter();
  // v0.7.50: 筛选 state (仅保留真实生效的维度)
  const [searchAll, setSearchAll] = useState("");
  const [name, setName] = useState("");
  const [company, setCompany] = useState("");
  const [position, setPosition] = useState("");
  const [region, setRegion] = useState("不限");
  const [activeStatus, setActiveStatus] = useState<string>("all");
  const [togglingFav, setTogglingFav] = useState<string | null>(null);
  const [activeGroup, setActiveGroup] = useState<string>("all");
  // v2 (2026-11-26 设计系统): 筛选面板默认收起。
  //   原来 10 维筛选常驻展开, 加上顶部 200px 高的紫按钮, 首屏一条候选人都看不到。
  //   现在默认收起, 工具栏一行 + 表格占满首屏; 要筛再展开。
  const [filterOpen, setFilterOpen] = useState(false);
  // 排序
  const [sortKey, setSortKey] = useState<string>("lastContact");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  // v0.5 批量脱敏导出 (Resume Redactor batch zip)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchLoading, setBatchLoading] = useState(false);
  const [batchError, setBatchError] = useState<string | null>(null);
  // M5 P4 P3 列表批量 (2026-09-03): 批量改拥有者 + 打标签 modal 状态
  const [showOwnerModal, setShowOwnerModal] = useState(false);
  const [showTagsModal, setShowTagsModal] = useState(false);
  const [ownerOptions, setOwnerOptions] = useState<{ id: string; name: string; role: string }[]>([]);
  const [ownerLoading, setOwnerLoading] = useState(false);
  const [tagInput, setTagInput] = useState("");
  const [tagInputList, setTagInputList] = useState<string[]>([]);  // 已加的 tag 暂存
  // 2026-12-28 品聘借鉴 第 1 项: 收藏夹 / 状态三语义
  const [folders, setFolders] = useState<FavoriteFolderProp[]>(foldersProp ?? []);
  const [activeFolderId, setActiveFolderId] = useState<string>("");
  const [statusMode, setStatusMode] = useState<StatusSemanticMode>("current");
  const [newFolderName, setNewFolderName] = useState("");
  const [folderBusy, setFolderBusy] = useState(false);
  const [folderMsg, setFolderMsg] = useState<string | null>(null);

  // 服务端刷新 (router.refresh) 后同步收藏夹
  useEffect(() => {
    setFolders(foldersProp ?? []);
  }, [foldersProp]);

  // v0.5 批量导出 handler (调 /api/candidates/batch-export, 拿 zip blob)
  const handleBatchExport = useCallback(async () => {
    if (selectedIds.size === 0 || batchLoading) return;
    setBatchLoading(true);
    setBatchError(null);
    try {
      const res = await fetch("/api/candidates/batch-export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          candidateIds: Array.from(selectedIds),
          level: "standard",
          format: "md",
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.message || data.error || `HTTP ${res.status}`);
      }
      // 拿 blob 自动下载
      const blob = await res.blob();
      const cd = res.headers.get("Content-Disposition") || "";
      const filenameMatch = cd.match(/filename="([^"]+)"/);
      const filename = filenameMatch?.[1] || `批量简历-脱敏-standard-${Date.now()}.zip`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      // 成功后清空选择
      setSelectedIds(new Set());
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "批量导出失败";
      setBatchError(msg);
    } finally {
      setBatchLoading(false);
    }
  }, [selectedIds, batchLoading]);

  // M5 P4 P3 列表批量 (2026-09-02): 批量改 candidate.status
  const handleBatchStatus = useCallback(async (newStatus: string) => {
    if (selectedIds.size === 0 || batchLoading) return;
    if (!confirm(`确认将选中的 ${selectedIds.size} 位候选人状态改为「${newStatus}」?`)) return;
    setBatchLoading(true);
    try {
      const r = await fetch("/api/candidate/batch-status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          candidateIds: Array.from(selectedIds),
          status: newStatus,
        }),
      });
      const data = await r.json();
      if (!r.ok) {
        alert(`批量改状态失败: ${data.message || data.error || "HTTP " + r.status}`);
        return;
      }
      const updatedCount = data.updated ?? 0;
      const failedCount = data.failed ?? 0;
      alert(`批量改状态完成\n更新 ${updatedCount} 人${failedCount > 0 ? ` · ${failedCount} 失败 (部分记录可能无权限)` : ""}`);
      setSelectedIds(new Set());
      // 刷新页面拉新数据
      router.refresh();
    } catch (e: any) {
      alert(`批量改状态失败: ${e?.message ?? String(e)}`);
    } finally {
      setBatchLoading(false);
    }
  }, [selectedIds, batchLoading, router]);

  // M5 P4 P3 列表批量 (2026-09-03 维护者继续): 批量改拥有者
  const openOwnerModal = useCallback(async () => {
    setShowOwnerModal(true);
    if (ownerOptions.length > 0) return;
    setOwnerLoading(true);
    try {
      const r = await fetch("/api/admin/users");
      const data = await r.json();
      if (r.ok && data.users) {
        setOwnerOptions(data.users.map((u: any) => ({ id: u.id, name: u.name, role: u.role })));
      }
    } catch (e) {
      console.error("加载用户列表失败:", e);
    } finally {
      setOwnerLoading(false);
    }
  }, [ownerOptions.length]);

  const handleBatchOwner = useCallback(async (newOwnerId: string) => {
    if (selectedIds.size === 0 || batchLoading) return;
    const owner = ownerOptions.find((o) => o.id === newOwnerId);
    if (!confirm(`确认将选中的 ${selectedIds.size} 位候选人拥有者改为「${owner?.name || newOwnerId}」?`)) return;
    setBatchLoading(true);
    try {
      const r = await fetch("/api/candidate/batch-owner", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          candidateIds: Array.from(selectedIds),
          newOwnerId,
        }),
      });
      const data = await r.json();
      if (!r.ok) {
        alert(`批量改拥有者失败: ${data.message || data.error || "HTTP " + r.status}`);
        return;
      }
      const updatedCount = data.updated ?? 0;
      const failedCount = data.failed ?? 0;
      alert(`批量改拥有者完成\n更新 ${updatedCount} 人 → ${data.newOwnerName || newOwnerId}${failedCount > 0 ? ` · ${failedCount} 失败 (部分记录可能无权限)` : ""}`);
      setSelectedIds(new Set());
      setShowOwnerModal(false);
      router.refresh();
    } catch (e: any) {
      alert(`批量改拥有者失败: ${e?.message ?? String(e)}`);
    } finally {
      setBatchLoading(false);
    }
  }, [selectedIds, batchLoading, ownerOptions, router]);

  // M5 P4 P3 列表批量 (2026-09-03 维护者继续): 批量打标签
  const addTagToList = useCallback(() => {
    const trimmed = tagInput.trim();
    if (!trimmed) return;
    if (tagInputList.includes(trimmed)) return;
    if (tagInputList.length >= 50) {
      alert("单次最多 50 个 tag");
      return;
    }
    setTagInputList([...tagInputList, trimmed]);
    setTagInput("");
  }, [tagInput, tagInputList]);

  const removeTagFromList = useCallback((tag: string) => {
    setTagInputList(tagInputList.filter((t) => t !== tag));
  }, [tagInputList]);

  const handleBatchTags = useCallback(async (mode: "add" | "replace") => {
    if (selectedIds.size === 0 || batchLoading) return;
    if (mode === "add" && tagInputList.length === 0) {
      alert("请输入至少 1 个 tag");
      return;
    }
    const modeLabel = mode === "add" ? "加" : "替换为";
    const confirmText = mode === "add"
      ? `确认给选中的 ${selectedIds.size} 位候选人加 ${tagInputList.length} 个 tag?\n${tagInputList.join(" / ")}`
      : `确认将选中的 ${selectedIds.size} 位候选人标签${modeLabel} ${tagInputList.length} 个?\n${tagInputList.join(" / ")}\n(原 tag 全部清空!)`;
    if (!confirm(confirmText)) return;
    setBatchLoading(true);
    try {
      const r = await fetch("/api/candidate/batch-tags", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          candidateIds: Array.from(selectedIds),
          tags: tagInputList,
          mode,
        }),
      });
      const data = await r.json();
      if (!r.ok) {
        alert(`批量打标签失败: ${data.message || data.error || "HTTP " + r.status}`);
        return;
      }
      const updatedCount = data.updated ?? 0;
      const failedCount = data.failed ?? 0;
      alert(`批量打标签完成 (${mode === "add" ? "追加" : "替换"})\n更新 ${updatedCount} 人${failedCount > 0 ? ` · ${failedCount} 失败 (部分记录可能无权限)` : ""}`);
      setSelectedIds(new Set());
      setShowTagsModal(false);
      setTagInput("");
      setTagInputList([]);
      router.refresh();
    } catch (e: any) {
      alert(`批量打标签失败: ${e?.message ?? String(e)}`);
    } finally {
      setBatchLoading(false);
    }
  }, [selectedIds, batchLoading, tagInputList, router]);

  // M5 P4 P3 列表批量 (2026-09-03 维护者继续): 批量导出 (跟 v0.5 脱敏导出 zip 区分, 新端点单数 /api/candidate/batch-export)
  const handleBatchExportP3 = useCallback(async () => {
    if (selectedIds.size === 0 || batchLoading) return;
    if (!confirm(`确认导出选中的 ${selectedIds.size} 位候选人字段为 CSV?\n(默认 8 字段: 姓名/公司/职位/电话/邮箱/状态/标签/拥有者)`)) return;
    setBatchLoading(true);
    try {
      const r = await fetch("/api/candidate/batch-export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          candidateIds: Array.from(selectedIds),
          // fields 不传 = 默认 8 字段; 想自定义可加 fields: ["name","phone","email"]
        }),
      });
      if (!r.ok) {
        let msg = "HTTP " + r.status;
        try {
          const data = await r.json();
          msg = data.message || data.error || msg;
        } catch { /* noop */ }
        alert(`批量导出失败: ${msg}`);
        return;
      }
      // 拿 zip blob + 让浏览器下载
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      // 解析 server 返的 filename
      const cd = r.headers.get("Content-Disposition") || "";
      const filenameMatch = cd.match(/filename\*=UTF-8''([^;]+)/);
      a.download = filenameMatch ? decodeURIComponent(filenameMatch[1]) : `批量候选人-${selectedIds.size}.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      const count = r.headers.get("X-Export-Count") || selectedIds.size;
      alert(`批量导出完成\n${count} 个候选人已下载 (${a.download})`);
    } catch (e: any) {
      alert(`批量导出失败: ${e?.message ?? String(e)}`);
    } finally {
      setBatchLoading(false);
    }
  }, [selectedIds, batchLoading]);

  // 快捷分类 (品聘式左侧分类) + count
  const groups = useMemo(() => {
    return QUICK_CATEGORIES.map((def) => ({
      key: def.key as string,
      label: def.label,
      hint: def.hint,
      count: candidates.filter((c) => matchesQuickCategory(c as any, def.key, currentUserId)).length,
    }));
  }, [candidates, currentUserId]);

  // 收藏夹过滤用的候选人数 id 集合 (含子收藏夹)
  const activeFolder = useMemo(
    () => folders.find((f) => f.id === activeFolderId) ?? null,
    [folders, activeFolderId],
  );
  const activeFolderCandidateSet = useMemo(() => {
    if (!activeFolder) return null as Set<string> | null;
    const ids = new Set<string>(activeFolder.candidateIds || []);
    for (const fid of collectFolderDescendantIds(folders as any, activeFolder.id)) {
      const child = folders.find((f) => f.id === fid);
      for (const cid of child?.candidateIds || []) ids.add(cid);
    }
    return ids;
  }, [activeFolder, folders]);

  const filtered = useMemo(() => {
    return candidates.filter((c) => {
      // 状态过滤: 三语义 (当前 / 所有 / 自己操作)
      if (activeStatus !== "all" && !matchesStatusSemantics(c, activeStatus, statusMode)) return false;
      // 快捷分类 (品聘式左侧分类): 我关注的 / 我的最近浏览 / 我入库的 / 我正在推荐 / 我正在客面 / 最近两个月看机会 / 所有人才
      if (!matchesQuickCategory(c as any, activeGroup as QuickCategoryKey, currentUserId)) return false;
      // 收藏夹过滤 (含子收藏夹)
      if (activeFolderCandidateSet && !activeFolderCandidateSet.has(c.id)) return false;
      // 全部搜索: 布尔检索语法 (空格=AND, 逗号=OR, 括号分组)
      if (searchAll) {
        const fields = [c.name, c.currentPosition, c.currentCompany, c.currentLevel, c.location, c.expectedSalary, ...(c.tags || [])];
        if (!matchesCandidateQuery(searchAll, fields)) return false;
      }
      if (name && !c.name?.includes(name)) return false;
      if (company && !c.currentCompany?.includes(company)) return false;
      if (position && !c.currentPosition?.includes(position)) return false;
      if (region !== "不限" && c.location !== region) return false;
      return true;
    });
  }, [candidates, searchAll, name, company, position, region, activeStatus, activeGroup, currentUserId, statusMode, activeFolderCandidateSet]);

  const sorted = useMemo(() => {
    const arr = [...filtered];
    // 「我的最近浏览」按打开详情页的时间倒序 (没有浏览时间的排最后)
    if (activeGroup === "recent") {
      arr.sort((a: any, b: any) => {
        const av = a.viewedAt ? new Date(a.viewedAt).getTime() : -1;
        const bv = b.viewedAt ? new Date(b.viewedAt).getTime() : -1;
        return bv - av;
      });
      return arr;
    }
    arr.sort((a: any, b: any) => {
      // 适配分是数字且可能为空: 走专门的数值比较, 没分的永远排最后
      // (通用分支里 "" 与数字比较会得到 NaN 结果, 排序会乱)
      if (sortKey === "fitScore") {
        const av = typeof a.fitScore === "number" ? a.fitScore : null;
        const bv = typeof b.fitScore === "number" ? b.fitScore : null;
        if (av === null && bv === null) return 0;
        if (av === null) return 1;
        if (bv === null) return -1;
        return sortDir === "asc" ? av - bv : bv - av;
      }
      const av = a[sortKey] ?? "";
      const bv = b[sortKey] ?? "";
      if (av < bv) return sortDir === "asc" ? -1 : 1;
      if (av > bv) return sortDir === "asc" ? 1 : -1;
      return 0;
    });
    return arr;
  }, [filtered, sortKey, sortDir, activeGroup]);

  // 当前生效的筛选条件 (工具栏 chips 用)
  const activeFilters = useMemo(() => {
    const out: { key: string; label: string; clear: () => void }[] = [];
    if (searchAll) out.push({ key: "searchAll", label: `搜索 ${searchAll}`, clear: () => setSearchAll("") });
    if (name) out.push({ key: "name", label: `姓名 ${name}`, clear: () => setName("") });
    if (company) out.push({ key: "company", label: `公司 ${company}`, clear: () => setCompany("") });
    if (position) out.push({ key: "position", label: `职位 ${position}`, clear: () => setPosition("") });
    if (region !== "不限") out.push({ key: "region", label: `地区 ${region}`, clear: () => setRegion("不限") });
    if (activeStatus !== "all") {
      const modeLabel = STATUS_SEMANTIC_MODES.find((m) => m.key === statusMode)?.label ?? "";
      out.push({
        key: "status",
        label: `${statusMode !== "current" ? modeLabel + "·" : ""}状态 ${STATUS_LABELS[activeStatus]?.label ?? activeStatus}`,
        clear: () => setActiveStatus("all"),
      });
    }
    if (activeFolder) {
      out.push({ key: "folder", label: `收藏夹 ${activeFolder.name}`, clear: () => setActiveFolderId("") });
    }
    return out;
  }, [searchAll, name, company, position, region, activeStatus, statusMode, activeFolder]);

  const clearAllFilters = useCallback(() => {
    setSearchAll("");
    setName("");
    setCompany("");
    setPosition("");
    setRegion("不限");
    setActiveStatus("all");
  }, []);

  // 状态计数
  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = { all: candidates.length };
    for (const s of Object.keys(STATUS_LABELS)) counts[s] = candidates.filter((c) => c.status === s).length;
    return counts;
  }, [candidates]);

  // 收藏 toggle
  const toggleFavorite = async (id: string) => {
    if (togglingFav) return;
    setTogglingFav(id);
    const target = candidates.find((c) => c.id === id);
    const newVal = !target?.favorite;
    try {
      const res = await fetch(`/api/advisor/candidates/${id}/favorite`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ favorite: newVal }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        alert(`收藏失败: ${err.error || res.statusText}`);
        return;
      }
      router.refresh();
    } catch (e: any) {
      alert(`收藏失败: ${e.message}`);
    } finally {
      setTogglingFav(null);
    }
  };

  // ===== 2026-12-28 品聘借鉴 第 1 项: 收藏夹操作 (新建 / 删除 / 改共享范围 / 加人 / 移出) =====
  const reloadFolders = useCallback(async () => {
    try {
      const res = await fetch("/api/advisor/candidates/favorites/folders", { credentials: "same-origin" });
      const data = await res.json().catch(() => ({}));
      if (data?.ok && Array.isArray(data.folders)) {
        const flat: FavoriteFolderProp[] = data.folders;
        // 服务端返回的是扁平顺序; 用 parentId 组装成带 depth 的顺序
        const byId = new Map(flat.map((f) => [f.id, f]));
        const children = new Map<string | null, FavoriteFolderProp[]>();
        for (const f of flat) {
          const pid = f.parentId && byId.has(f.parentId) ? f.parentId : null;
          const arr = children.get(pid) ?? [];
          arr.push(f);
          children.set(pid, arr);
        }
        const out: FavoriteFolderProp[] = [];
        const walk = (pid: string | null, depth: number) => {
          for (const f of children.get(pid) ?? []) {
            out.push({ ...f, depth });
            walk(f.id, depth + 1);
          }
        };
        walk(null, 0);
        setFolders(out);
      }
    } catch {
      // 静默失败: 保留旧列表, 下个动作再试
    }
  }, []);

  const createFolder = useCallback(async () => {
    const name = newFolderName.trim();
    if (!name || folderBusy) return;
    setFolderBusy(true);
    setFolderMsg(null);
    try {
      const res = await fetch("/api/advisor/candidates/favorites/folders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ name, shareScope: "private" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        setFolderMsg(data?.message || data?.error || `新建收藏夹失败 (HTTP ${res.status})`);
        return;
      }
      setNewFolderName("");
      await reloadFolders();
    } catch (e: any) {
      setFolderMsg(`新建收藏夹失败: ${e?.message ?? String(e)}`);
    } finally {
      setFolderBusy(false);
    }
  }, [newFolderName, folderBusy, reloadFolders]);

  const deleteFolder = useCallback(async (id: string, name: string) => {
    if (folderBusy) return;
    if (typeof window !== "undefined" && !window.confirm(`删除收藏夹「${name}」？夹内条目会一起移除（不影响候选人本身）。`)) return;
    setFolderBusy(true);
    setFolderMsg(null);
    try {
      const res = await fetch(`/api/advisor/candidates/favorites/folders/${encodeURIComponent(id)}`, {
        method: "DELETE",
        credentials: "same-origin",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        setFolderMsg(data?.message || data?.error || `删除失败 (HTTP ${res.status})`);
        return;
      }
      if (activeFolderId === id) setActiveFolderId("");
      await reloadFolders();
    } catch (e: any) {
      setFolderMsg(`删除失败: ${e?.message ?? String(e)}`);
    } finally {
      setFolderBusy(false);
    }
  }, [folderBusy, activeFolderId, reloadFolders]);

  const cycleShareScope = useCallback(async (f: FavoriteFolderProp) => {
    if (folderBusy) return;
    const cur = normalizeShareScope(f.shareScope);
    const next = cur === "private" ? "team" : cur === "team" ? "all" : "private";
    setFolderBusy(true);
    setFolderMsg(null);
    try {
      const res = await fetch(`/api/advisor/candidates/favorites/folders/${encodeURIComponent(f.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ shareScope: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        setFolderMsg(data?.message || data?.error || `改共享范围失败 (HTTP ${res.status})`);
        return;
      }
      await reloadFolders();
    } catch (e: any) {
      setFolderMsg(`改共享范围失败: ${e?.message ?? String(e)}`);
    } finally {
      setFolderBusy(false);
    }
  }, [folderBusy, reloadFolders]);

  const addSelectedToFolder = useCallback(async (folderId: string) => {
    if (folderBusy || selectedIds.size === 0) return;
    setFolderBusy(true);
    setFolderMsg(null);
    try {
      const res = await fetch(`/api/advisor/candidates/favorites/folders/${encodeURIComponent(folderId)}/items`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ candidateIds: Array.from(selectedIds) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        setFolderMsg(data?.message || data?.error || `加入收藏夹失败 (HTTP ${res.status})`);
        return;
      }
      setFolderMsg(`已加入 ${data.added ?? 0} 人${data.skipped ? ` · 已在夹内 ${data.skipped} 人` : ""}`);
      await reloadFolders();
    } catch (e: any) {
      setFolderMsg(`加入收藏夹失败: ${e?.message ?? String(e)}`);
    } finally {
      setFolderBusy(false);
    }
  }, [folderBusy, selectedIds, reloadFolders]);

  const removeFromActiveFolder = useCallback(async (candidateId: string) => {
    if (!activeFolder || folderBusy) return;
    setFolderBusy(true);
    setFolderMsg(null);
    try {
      const res = await fetch(`/api/advisor/candidates/favorites/folders/${encodeURIComponent(activeFolder.id)}/items`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ candidateIds: [candidateId] }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        setFolderMsg(data?.message || data?.error || `移出失败 (HTTP ${res.status})`);
        return;
      }
      await reloadFolders();
    } catch (e: any) {
      setFolderMsg(`移出失败: ${e?.message ?? String(e)}`);
    } finally {
      setFolderBusy(false);
    }
  }, [activeFolder, folderBusy, reloadFolders]);

  // 列排序
  const handleSort = (key: string) => {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("desc");
    }
  };

  const SortIcon = ({ k }: { k: string }) => sortKey === k ? (sortDir === "desc" ? " ↓" : " ↑") : "";

  return (
    <div className="v750-split">
      {/* ===== 左侧 200px sticky 分组树 (借鉴同类系统) ===== */}
      <div className="v750-group-tree">
        {groups.map((g) => (
          <div
            key={g.key}
            className={`v750-group-item ${activeGroup === g.key && !activeFolderId ? "active" : ""}`}
            onClick={() => {
              setActiveGroup(g.key);
              setActiveFolderId("");
            }}
            title={g.hint}
          >
            <span>{g.label}</span>
            <span className="count">{g.count}</span>
          </div>
        ))}

        {/* 2026-12-28 品聘借鉴: 人才收藏夹 (自定义文件夹 + 共享范围 + 加入/移出) */}
        <div className="ai-muted pg-mt-4">收藏夹</div>
        {folders.length === 0 ? (
          <div className="ai-muted">暂无收藏夹</div>
        ) : (
          folders.map((f) => (
            <div
              key={f.id}
              className={`v750-group-item ${activeFolderId === f.id ? "active" : ""}`}
              onClick={() => setActiveFolderId(f.id)}
              title={`${f.isOwner ? "我的收藏夹" : "共享收藏夹"}${f.ownerName ? " · " + f.ownerName : ""} · ${SHARE_SCOPE_LABEL[normalizeShareScope(f.shareScope)]}`}
            >
              <span>
                {"\u3000".repeat(f.depth || 0)}
                {f.name}
              </span>
              <span className="count">{f.itemCount}</span>
              {f.isOwner ? (
                <button
                  type="button"
                  className="v750-toolbar-btn"
                  disabled={folderBusy}
                  title="切换共享范围 (仅自己 → 团队 → 所有人)"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    cycleShareScope(f);
                  }}
                >
                  {SHARE_SCOPE_LABEL[normalizeShareScope(f.shareScope)]}
                </button>
              ) : null}
              {f.isOwner ? (
                <button
                  type="button"
                  className="v750-toolbar-btn"
                  disabled={folderBusy}
                  title="删除收藏夹"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    deleteFolder(f.id, f.name);
                  }}
                >
                  删
                </button>
              ) : null}
            </div>
          ))
        )}

        <div className="ai-row pg-mt-4">
          <input
            type="text"
            className="v750-filter-input"
            placeholder="新建收藏夹名称"
            aria-label="新建收藏夹名称"
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
          />
          <button
            type="button"
            className="v750-toolbar-btn"
            disabled={folderBusy || !newFolderName.trim()}
            onClick={createFolder}
          >
            新建
          </button>
        </div>
        {folderMsg ? <div className="ai-muted">{folderMsg}</div> : null}
      </div>

      {/* ===== 右侧主区 ===== */}
      <div>
        {/* v2 (2026-11-26): 工具栏 —— 搜索 + 筛选开关 + 已选条件 chips。
            原来 10 维筛选常驻展开, 表格被挤到折叠线以下, 首屏看不到一条数据。 */}
        <div className="cand-toolbar">
          <input
            className="cand-toolbar__search"
            type="text"
            placeholder="搜索候选人 (姓名、公司、职位、地区、标签)"
            aria-label="搜索候选人"
            value={searchAll}
            onChange={(e) => setSearchAll(e.target.value)}
          />
          <button
            className={`cand-toolbar__btn ${activeFilters.length > 0 ? "is-on" : ""}`}
            onClick={() => setFilterOpen((v) => !v)}
            aria-expanded={filterOpen}
          >
            筛选{activeFilters.length > 0 ? ` ${activeFilters.length}` : ""}
          </button>
          {activeFilters.length > 0 ? (
            <>
              <div className="cand-chips">
                {activeFilters.map((f) => (
                  <span key={f.key} className="cand-chip">
                    {f.label}
                    <button onClick={f.clear} aria-label={`清除筛选 ${f.label}`}>×</button>
                  </span>
                ))}
              </div>
              <button className="cand-toolbar__btn cand-toolbar__btn--quiet" onClick={clearAllFilters}>
                清空
              </button>
            </>
          ) : null}
        </div>

        {filterOpen && (
        <div className="v750-filter-panel">
          {/* 1. 全部搜索 —— 搜索框已提到工具栏, 这里只保留"全部"快捷态 */}
          <div className="v750-filter-row">
            <div className="v750-filter-label">全部</div>
            <div className="v750-filter-content">
              {searchAll ? (
                <button className="v750-pill active" onClick={() => setSearchAll("")}>
                  {searchAll} ×
                </button>
              ) : (
                <span className="v750-pill active">全部</span>
              )}
            </div>
          </div>
          {/* 2. 姓名 */}
          <div className="v750-filter-row">
            <div className="v750-filter-label">姓名</div>
            <div className="v750-filter-content">
              <input
                type="text"
                className="v750-filter-input pg-filter-input--w"
                placeholder="智能拼音"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
          </div>
          {/* 3. 公司 */}
          <div className="v750-filter-row">
            <div className="v750-filter-label">公司</div>
            <div className="v750-filter-content">
              <select className="v750-filter-select" defaultValue="最近经历">
                <option>最近经历</option>
                <option>所有经历</option>
              </select>
              <input
                type="text"
                className="v750-filter-input"
                placeholder="请输入"
                value={company}
                onChange={(e) => setCompany(e.target.value)}
              />
            </div>
          </div>
          {/* 4. 职位 */}
          <div className="v750-filter-row">
            <div className="v750-filter-label">职位</div>
            <div className="v750-filter-content">
              <select className="v750-filter-select" defaultValue="最近经历">
                <option>最近经历</option>
                <option>所有经历</option>
              </select>
              <input
                type="text"
                className="v750-filter-input"
                placeholder="请输入"
                value={position}
                onChange={(e) => setPosition(e.target.value)}
              />
            </div>
          </div>
          {/* 5. 地区 chips */}
          <div className="v750-filter-row">
            <div className="v750-filter-label">地区</div>
            <div className="v750-filter-content">
              {REGIONS.map((r) => (
                <button
                  key={r}
                  className={`v750-pill ${region === r ? "active" : ""}`}
                  onClick={() => setRegion(r)}
                >
                  {r}
                </button>
              ))}
            </div>
          </div>
          {/* 2026-12-28 品聘借鉴: 状态三语义 (当前 / 所有 / 自己操作) */}
          <div className="v750-filter-row">
            <div className="v750-filter-label">状态</div>
            <div className="v750-filter-content">
              <select
                className="v750-filter-select"
                aria-label="状态语义"
                value={statusMode}
                onChange={(e) => setStatusMode(e.target.value as StatusSemanticMode)}
                title="当前 = 候选人当前状态；所有 = 当前或历史上出现过；自己操作 = 由我操作过"
              >
                {STATUS_SEMANTIC_MODES.map((m) => (
                  <option key={m.key} value={m.key}>
                    {m.label}
                  </option>
                ))}
              </select>
              <button
                className={`v750-pill ${activeStatus === "all" ? "active" : ""}`}
                onClick={() => setActiveStatus("all")}
              >
                全部
              </button>
              {Object.entries(STATUS_LABELS).map(([key, meta]) => (
                <button
                  key={key}
                  className={`v750-pill ${activeStatus === key ? "active" : ""}`}
                  onClick={() => setActiveStatus(key)}
                  title={STATUS_SEMANTIC_MODES.find((m) => m.key === statusMode)?.hint}
                >
                  {meta.label}
                </button>
              ))}
            </div>
          </div>
          {/* 行业/职能/学历/简历推荐/客户面试/项目阶段: 无真实数据字段, 已删除假筛选行 */}
        </div>
        )}

        {/* 表格 */}
        <div className="pg-mt-4">
          <div className="v750-list-header">
            <div className="v750-list-count">共 <b>{sorted.length}</b> 条</div>
            <div className="v750-list-toolbar">
              {/* M5 P4 P3 列表批量 (2026-09-02): 选中后显示批量改 status 下拉 */}
              {selectedIds.size > 0 ? (
                <>
                  <span className="pg-sel-count">
                    已选 <b className="pg-sel-count__num">{selectedIds.size}</b> 人
                  </span>
                  <select
                    className="v750-toolbar-btn pg-batch-select"
                    disabled={batchLoading}
                    value=""
                    onChange={async (e) => {
                      const newStatus = e.target.value;
                      if (!newStatus) return;
                      await handleBatchStatus(newStatus);
                      e.target.value = "";
                    }}
                  >
                    <option value="">{batchLoading ? "处理中..." : "批量改状态 ▾"}</option>
                    <option value="active">→ 在库</option>
                    <option value="passive">→ 看机会</option>
                    <option value="interviewing">→ 面试中</option>
                    <option value="offered">→ 已 Offer</option>
                    <option value="placed">→ 已入职</option>
                    <option value="archived">→ 归档</option>
                  </select>
                  <button
                    className="v750-toolbar-btn"
                    onClick={() => setShowTagsModal(true)}
                    disabled={batchLoading}
                    title="批量给选中的候选人加标签或替换标签"
                  >
                    打标签
                  </button>
                  <button
                    className="v750-toolbar-btn"
                    onClick={openOwnerModal}
                    disabled={batchLoading}
                    title="批量改拥有者 (仅限你负责的候选人)"
                  >
                    改拥有者
                  </button>
                  <select
                    className="v750-toolbar-btn pg-batch-select"
                    disabled={batchLoading || folderBusy || folders.length === 0}
                    value=""
                    aria-label="加入收藏夹"
                    onChange={async (e) => {
                      const fid = e.target.value;
                      if (!fid) return;
                      await addSelectedToFolder(fid);
                      e.target.value = "";
                    }}
                  >
                    <option value="">{folders.length === 0 ? "无收藏夹" : "加入收藏夹 ▾"}</option>
                    {folders.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                  <button
                    className="v750-toolbar-btn"
                    onClick={handleBatchExportP3}
                    disabled={batchLoading}
                    title="批量导出候选人基础信息 (CSV, 打包为 zip)"
                  >
                    {batchLoading ? "导出中..." : "批量导出"}
                  </button>
                  <button
                    className="v750-toolbar-btn"
                    onClick={() => setSelectedIds(new Set())}
                    title="清除选择"
                    aria-label="清除选择"
                  >
                    <Icon name="close" size={14} />
                  </button>
                </>
              ) : (
                <button className="v750-toolbar-btn pg-is-disabled" disabled>批量操作 (先勾选)</button>
              )}
              <a href="/advisor/candidates/new" className="v750-toolbar-btn primary pg-no-underline">+ 新建候选人</a>
            </div>
          </div>
          <div className="v750-list-table">
            <table>
              <thead>
                <tr>
                  <th className="pg-col-check">
                    <input
                      type="checkbox"
                      checked={filtered.length > 0 && filtered.every((c) => selectedIds.has(c.id))}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedIds(new Set(filtered.map((c) => c.id)));
                        } else {
                          setSelectedIds(new Set());
                        }
                      }}
                      aria-label="全选"
                    />
                  </th>
                  <th className="pg-col-name" onClick={() => handleSort("name")}>姓名{SortIcon({ k: "name" })}</th>
                  <th className="pg-col-company" onClick={() => handleSort("currentCompany")}>公司{SortIcon({ k: "currentCompany" })}</th>
                  <th className="pg-col-position">职位</th>
                  <th className="pg-col-region" onClick={() => handleSort("location")}>地区{SortIcon({ k: "location" })}</th>
                  {/* 2026-11-29: 按项目筛选时显示岗位适配分 (来自 /api 侧的 fitJob 引擎) */}
                  <th
                    className="pg-col-fit cand-filter-th-sort"
                    title="跟当前筛选岗位的匹配程度, 与综合分不是一回事"
                    onClick={() => handleSort("fitScore")}
                  >
                    适配{SortIcon({ k: "fitScore" })}
                  </th>
                  <th className="pg-col-status">状态</th>
                  <th className="pg-col-owner">拥有者</th>
                  <th className="pg-col-date" onClick={() => handleSort("lastContact")}>最近联系{SortIcon({ k: "lastContact" })}</th>
                  {/* 2026-12-14 (维护者): 「以这位为例, 两个页面都没有 加入项目 的按钮」
                      列表原先**没有操作列**, 加项目只能进详情页。补一列。 */}
                  <th className="pg-col-action">操作</th>
                </tr>
              </thead>
              <tbody>
                {sorted.length === 0 ? (
                  <tr><td colSpan={10} className="pg-empty-row">没有匹配的候选人 · 试试调整筛选条件</td></tr>
                ) : (
                  sorted.map((c) => (
                    <tr key={c.id}>
                      <td>
                        <input
                          type="checkbox"
                          checked={selectedIds.has(c.id)}
                          onChange={(e) => {
                            const next = new Set(selectedIds);
                            if (e.target.checked) next.add(c.id);
                            else next.delete(c.id);
                            setSelectedIds(next);
                          }}
                          aria-label={`选择 ${c.name}`}
                        />
                      </td>
                      <td className="v-name" data-label="姓名">
                        <svg
                          className={`v750-icon-btn pg-fav ${c.favorite ? "pg-fav--on" : ""}`}
                          width="14"
                          height="14"
                          viewBox="0 0 24 24"
                          fill="currentColor"
                          onClick={() => toggleFavorite(c.id)}
                          role="button"
                          aria-label={c.favorite ? "取消收藏" : "收藏"}
                        ><path d="M12 17.27 18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z"/></svg>
                        <Icon name="clipboard" size={14} className="v750-icon-btn" />
                        <CandidatePreviewPanel candidateId={c.id} name={c.name}>
                          <a href={`/advisor/candidates/${c.id}`} className="v750-name-link">{c.name}</a>
                        </CandidatePreviewPanel>
                      </td>
                      <td data-label="公司" className="pg-cell-ellipsis" title={c.currentCompany || ""}>
                        {c.currentCompany || "—"}
                        {c.id?.startsWith("sample") && <Tag tone="info" size="sm">样本数据</Tag>}
                      </td>
                      <td data-label="职位" className="pg-cell-ellipsis" title={c.currentPosition || ""}>
                        {c.currentPosition || "—"}
                      </td>
                      <td data-label="地区">{c.location || "—"}</td>
                      <td data-label="适配">
                        {typeof c.fitScore === "number" ? (
                          <span
                            title={c.fitVerdict || ""}
                            className="cand-filter-fit-score"
                            style={{
                              color:
                                c.fitScore >= 82
                                  ? "var(--ds-ok-ink)"
                                  : c.fitScore >= 70
                                    ? "var(--ds-accent-ink)"
                                    : c.fitScore >= 58
                                      ? "var(--ds-warn-ink)"
                                      : "var(--ds-danger-ink)",
                            }}
                          >
                            {c.fitScore}
                          </span>
                        ) : (
                          <span className="cand-filter-muted">—</span>
                        )}
                      </td>
                      <td data-label="状态">
                        {c.status && STATUS_LABELS[c.status] ? (
                          <Tag tone={STATUS_LABELS[c.status].tone} size="sm">{STATUS_LABELS[c.status].label}</Tag>
                        ) : "—"}
                      </td>
                      <td data-label="拥有者" className="pg-col-owner">{c.ownerName || "未分配"}</td>
                      <td data-label="最近联系">{c.lastContact || "—"}</td>
                      {/* 2026-12-14 (维护者): 补「加入项目」入口。
                          不按 owner 隐藏 —— 是不是你负责的候选人, 都能加进项目
                          (ownerId 是"谁维护这份档案", 与"要不要推荐进项目"是两件事)。 */}
                      <td data-label="操作" className="pg-col-action">
                        <AddToProjectButton
                          candidateId={c.id}
                          candidateName={c.name}
                          onDone={() => router.refresh()}
                          variant="default"
                          size="sm"
                          label="加入项目"
                        />
                        {activeFolder && activeFolder.candidateIds?.includes(c.id) ? (
                          <button
                            type="button"
                            className="v750-toolbar-btn"
                            disabled={folderBusy}
                            title={`从收藏夹「${activeFolder.name}」移出`}
                            onClick={() => removeFromActiveFolder(c.id)}
                          >
                            移出收藏夹
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* v0.6: 顶部 sticky 状态栏 (X/50 已选 实时计数, 跟底部 sticky 操作栏呼应) */}
      {selectedIds.size > 0 && (
        <div role="status" aria-live="polite" className="pg-sel-bar">
          <b>{selectedIds.size}</b>
          <span>/ 50 已选</span>
          <span className="pg-sel-bar__meta">
            (列表已过滤 {filtered.length} / 总 {candidates.length})
          </span>
          <Button
            variant="default"
            size="sm"
            onClick={() => setSelectedIds(new Set())}
            className="pg-sel-bar__clear"
            aria-label="清空选择"
          >
            清空
          </Button>
        </div>
      )}

      {/* v0.5 批量脱敏导出 zip (Resume Redactor batch zip) - sticky bottom 操作栏 */}
      {selectedIds.size > 0 && (
        <div role="region" aria-label="批量脱敏导出操作栏" className="pg-batch-bar">
          <span className="pg-batch-bar__title">
            已选 {selectedIds.size} 位候选人
          </span>
          <Button
            variant="default"
            size="sm"
            onClick={() => setShowTagsModal(true)}
            disabled={batchLoading}
            aria-label="批量打标签"
          >
            打标签
          </Button>
          <Button
            variant="default"
            size="sm"
            onClick={openOwnerModal}
            disabled={batchLoading}
            aria-label="批量改拥有者"
          >
            改拥有者
          </Button>
          <Button
            variant="default"
            size="sm"
            onClick={handleBatchExportP3}
            disabled={batchLoading}
            aria-label="批量导出候选人基础信息"
          >
            {batchLoading ? "导出中..." : "批量导出"}
          </Button>
          {/* 2026-12-14 (外部 Agent 反馈): 批量操作里原先没有「加入项目」,
              勾选 10 个人只能逐行点 10 次。补批量入口。 */}
          <BatchAddToProjectButton candidateIds={Array.from(selectedIds)} size="sm" />
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setSelectedIds(new Set())}
            disabled={batchLoading}
            aria-label="清空选择"
          >
            清空
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={handleBatchExport}
            className="pg-batch-bar__primary"
            disabled={batchLoading}
            aria-label="批量脱敏导出"
          >
            {batchLoading ? "导出中..." : "批量脱敏导出"}
          </Button>
          {batchError && (
            <>
              <span className="pg-batch-bar__error" role="alert">
                失败: {batchError}
              </span>
              <Button
                variant="danger"
                size="sm"
                onClick={() => {
                  setBatchError(null);
                  handleBatchExport();
                }}
                disabled={batchLoading}
                aria-label="重试批量导出"
              >
                重试
              </Button>
            </>
          )}
        </div>
      )}

      {/* M5 P4 P3 列表批量 (2026-09-03 维护者继续): 批量改拥有者 modal */}
      <BatchOwnerModal
        open={showOwnerModal}
        selectedCount={selectedIds.size}
        ownerOptions={ownerOptions}
        ownerLoading={ownerLoading}
        onClose={() => setShowOwnerModal(false)}
        onApply={handleBatchOwner}
      />

      {/* M5 P4 P3 列表批量 (2026-09-03 维护者继续): 批量打标签 modal */}
      <BatchTagsModal
        open={showTagsModal}
        selectedCount={selectedIds.size}
        tagInput={tagInput}
        setTagInput={setTagInput}
        tagInputList={tagInputList}
        addTagToList={addTagToList}
        removeTagFromList={removeTagFromList}
        batchLoading={batchLoading}
        onClose={() => setShowTagsModal(false)}
        onApply={handleBatchTags}
      />
    </div>
  );
}