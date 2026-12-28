// 统一 API 客户端 (v0.9.0 整改)
//   - 鉴权一律走 cookie 会话 (credentials: "same-origin")
//   - 禁止在任何客户端代码里写死 x-user-id 头
//   - 统一错误处理: 非 2xx 抛 ApiError, 附带 status 与后端 message
//   - SWR fetcher 直接用 swrFetcher

export class ApiError extends Error {
  status: number;
  payload: unknown;

  constructor(status: number, message: string, payload?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.payload = payload;
  }
}

type JsonBody = Record<string, unknown> | unknown[] | null;

async function parseError(res: Response): Promise<ApiError> {
  let message = `HTTP ${res.status}`;
  let payload: unknown = null;
  try {
    payload = await res.json();
    const p = payload as { message?: string; error?: string; reason?: string };
    message = p?.message || p?.error || p?.reason || message;
  } catch {
    // 非 JSON 响应, 保留 HTTP 状态码信息
  }
  return new ApiError(res.status, message, payload);
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: "same-origin",
    ...init,
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers || {}),
    },
  });
  if (!res.ok) throw await parseError(res);
  // 204 No Content 直接返回 null
  if (res.status === 204) return null as T;
  return (await res.json()) as T;
}

export function apiGet<T>(url: string): Promise<T> {
  return request<T>(url);
}

export function apiPost<T>(url: string, body?: JsonBody): Promise<T> {
  return request<T>(url, {
    method: "POST",
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export function apiPatch<T>(url: string, body?: JsonBody): Promise<T> {
  return request<T>(url, {
    method: "PATCH",
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export function apiDelete<T>(url: string): Promise<T> {
  return request<T>(url, { method: "DELETE" });
}

// SWR fetcher: useSWR("/api/xxx", swrFetcher)
export const swrFetcher = <T = unknown>(url: string): Promise<T> => apiGet<T>(url);
