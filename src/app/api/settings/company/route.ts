// AI Hunter · /api/settings/company (v0.8.6)
// GET /api/settings/company  → 返当前 workspace 的 CompanySetting
// PUT /api/settings/company  body: { shortName?, companyUrl?, meetingRoomRememberUsername?, loginLogo?, navLogo?, favicon?, loginCarousel?, loginBackground? }
//
// 鉴权: admin + boss 角色可读写, 其他角色只能读 (或 403)
// 一个 workspace 一条 CompanySetting 记录 (workspaceId 唯一)

import { NextRequest } from "next/server";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const WRITABLE_ROLES = new Set(["admin", "boss"]);

/** 拿当前 workspaceId (MVP 阶段: 拿 prisma 里第一个 workspace)
 *  v0.8.6 局限: User session 没 workspaceId 字段, 简化取第一条
 *  后续 v0.9+ 改: User 加 workspaceId, session 带过去
 */
async function getCurrentWorkspaceId(): Promise<string | null> {
  const ws = await prisma.workspace.findFirst({ select: { id: true } });
  return ws?.id || null;
}

function emptyRecord(workspaceId: string) {
  return {
    workspaceId,
    shortName: null as string | null,
    companyUrl: null as string | null,
    meetingRoomRememberUsername: true,
    loginLogo: null as string | null,
    navLogo: null as string | null,
    favicon: null as string | null,
    loginCarousel: null as string | null,
    loginBackground: null as string | null,
    // v0.8.8 localization
    defaultLanguage: "zh-CN",
    weekStart: "monday",
    dateFormat: "YYYY/MM/DD",
    resumeDateFormatEn: "Jan 2024",
    timeFormat: "24h",
    fiscalYearStartMonth: 1,
    // v0.8.9 theme
    themeNavBgColor: "#2563eb",
    themeSidebarBgColor: "#ffffff",
    themeDarkLogo: null as string | null,
    themeAllowUserCustom: true,
    // v0.8.14 calendar
    calendarDefaultView: "week",
    calendarTaskReminder: 15,
    calendarTaskShare: "private",
    updatedBy: null as string | null,
    updatedAt: null as string | null,
  };
}

export async function GET(_req: NextRequest) {
  const session = await getSessionFromCookiesAsync();
  if (!session) {
    return new Response(JSON.stringify({ error: "unauthorized" }), {
      status: 401, headers: { "Content-Type": "application/json" },
    });
  }

  const workspaceId = await getCurrentWorkspaceId();
  if (!workspaceId) {
    return new Response(JSON.stringify({ error: "no_workspace", message: "系统无 workspace 记录" }), {
      status: 500, headers: { "Content-Type": "application/json" },
    });
  }

  const existing = await prisma.companySetting.findUnique({ where: { workspaceId } });
  return new Response(
    JSON.stringify(existing ?? emptyRecord(workspaceId)),
    { status: 200, headers: { "Content-Type": "application/json" } }
  );
}

export async function PUT(req: NextRequest) {
  const session = await getSessionFromCookiesAsync();
  if (!session) {
    return new Response(JSON.stringify({ error: "unauthorized" }), {
      status: 401, headers: { "Content-Type": "application/json" },
    });
  }

  if (!WRITABLE_ROLES.has(session.role)) {
    return new Response(
      JSON.stringify({ error: "forbidden", message: "仅 admin / boss 角色可修改公司信息" }),
      { status: 403, headers: { "Content-Type": "application/json" } }
    );
  }

  const workspaceId = await getCurrentWorkspaceId();
  if (!workspaceId) {
    return new Response(JSON.stringify({ error: "no_workspace" }), {
      status: 500, headers: { "Content-Type": "application/json" },
    });
  }

  let body: any;
  try { body = await req.json(); } catch {
    return new Response(JSON.stringify({ error: "invalid_json" }), {
      status: 400, headers: { "Content-Type": "application/json" },
    });
  }

  // 字段白名单 (避免任意字段写入)
  const updateData: any = { updatedBy: session.id };
  if (typeof body.shortName === "string") updateData.shortName = body.shortName.slice(0, 100) || null;
  if (typeof body.companyUrl === "string") updateData.companyUrl = body.companyUrl.slice(0, 200) || null;
  if (typeof body.meetingRoomRememberUsername === "boolean") {
    updateData.meetingRoomRememberUsername = body.meetingRoomRememberUsername;
  }
  // 5 个图片字段 (data URI 或 URL)
  for (const f of ["loginLogo", "navLogo", "favicon", "loginCarousel", "loginBackground"] as const) {
    if (body[f] === null) {
      updateData[f] = null;
    } else if (typeof body[f] === "string") {
      // 大小限制: data URI 不超过 2MB (~2.7MB 字符串)
      if (body[f].length > 3 * 1024 * 1024) {
        return new Response(
          JSON.stringify({ error: "image_too_large", message: `${f} 超过 2MB 限制` }),
          { status: 400, headers: { "Content-Type": "application/json" } }
        );
      }
      updateData[f] = body[f];
    }
  }
  // v0.8.8 本地化 6 字段
  const LANGS = new Set(["zh-CN", "en", "zh-TW"]);
  const WEEK_STARTS = new Set(["monday", "sunday"]);
  const DATE_FORMATS = new Set(["YYYY/MM/DD", "DD/MM/YYYY", "MM/DD/YYYY", "YYYY-MM-DD"]);
  const RESUME_DATE_FORMATS_EN = new Set(["Jan 2024", "January 2024", "2024-01", "2024/01"]);
  const TIME_FORMATS = new Set(["12h", "24h"]);
  if (typeof body.defaultLanguage === "string" && LANGS.has(body.defaultLanguage)) {
    updateData.defaultLanguage = body.defaultLanguage;
  }
  if (typeof body.weekStart === "string" && WEEK_STARTS.has(body.weekStart)) {
    updateData.weekStart = body.weekStart;
  }
  if (typeof body.dateFormat === "string" && DATE_FORMATS.has(body.dateFormat)) {
    updateData.dateFormat = body.dateFormat;
  }
  if (typeof body.resumeDateFormatEn === "string" && RESUME_DATE_FORMATS_EN.has(body.resumeDateFormatEn)) {
    updateData.resumeDateFormatEn = body.resumeDateFormatEn;
  }
  if (typeof body.timeFormat === "string" && TIME_FORMATS.has(body.timeFormat)) {
    updateData.timeFormat = body.timeFormat;
  }
  if (typeof body.fiscalYearStartMonth === "number" && body.fiscalYearStartMonth >= 1 && body.fiscalYearStartMonth <= 12) {
    updateData.fiscalYearStartMonth = Math.floor(body.fiscalYearStartMonth);
  }
  // v0.8.9 主题 4 字段
  // 6 色调色板 (跟 参考实现 g-swatch 一致)
  const THEME_COLORS = new Set(["#2F7DF6", "#E0457B", "#2BA471", "#7C5CFF", "#F59300", "#00B8C9", "#2563eb", "#ffffff", "#1a1a1a"]);
  if (typeof body.themeNavBgColor === "string" && /^#[0-9a-fA-F]{6}$/.test(body.themeNavBgColor)) {
    updateData.themeNavBgColor = body.themeNavBgColor;
  }
  if (typeof body.themeSidebarBgColor === "string" && /^#[0-9a-fA-F]{6}$/.test(body.themeSidebarBgColor)) {
    updateData.themeSidebarBgColor = body.themeSidebarBgColor;
  }
  if (body.themeDarkLogo === null) {
    updateData.themeDarkLogo = null;
  } else if (typeof body.themeDarkLogo === "string") {
    if (body.themeDarkLogo.length > 3 * 1024 * 1024) {
      return new Response(
        JSON.stringify({ error: "image_too_large", message: "themeDarkLogo 超过 2MB 限制" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }
    updateData.themeDarkLogo = body.themeDarkLogo;
  }
  if (typeof body.themeAllowUserCustom === "boolean") {
    updateData.themeAllowUserCustom = body.themeAllowUserCustom;
  }
  // v0.8.14 日历 3 字段
  const CALENDAR_VIEWS = new Set(["day", "week", "month"]);
  const CALENDAR_SHARES = new Set(["private", "team", "public"]);
  if (typeof body.calendarDefaultView === "string") {
    if (!CALENDAR_VIEWS.has(body.calendarDefaultView)) {
      return new Response(
        JSON.stringify({ error: "invalid_view", message: `calendarDefaultView 必须是 ${[...CALENDAR_VIEWS].join(" | ")}` }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }
    updateData.calendarDefaultView = body.calendarDefaultView;
  }
  if (typeof body.calendarTaskReminder === "number" && body.calendarTaskReminder >= 0 && body.calendarTaskReminder <= 1440) {
    updateData.calendarTaskReminder = Math.floor(body.calendarTaskReminder);
  }
  if (typeof body.calendarTaskShare === "string") {
    if (!CALENDAR_SHARES.has(body.calendarTaskShare)) {
      return new Response(
        JSON.stringify({ error: "invalid_share", message: `calendarTaskShare 必须是 ${[...CALENDAR_SHARES].join(" | ")}` }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }
    updateData.calendarTaskShare = body.calendarTaskShare;
  }

  // upsert (workspaceId 唯一, 不存在则创建)
  const result = await prisma.companySetting.upsert({
    where: { workspaceId },
    create: { id: `cs-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, workspaceId, ...updateData },
    update: updateData,
  });

  return new Response(
    JSON.stringify({ ok: true, data: result }),
    { status: 200, headers: { "Content-Type": "application/json" } }
  );
}
