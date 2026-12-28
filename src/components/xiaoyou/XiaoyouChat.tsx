// AI Hunter · 小有 Copilot 浮动 chat 组件
// 浮动按钮 + 可展开 chat panel, 流式响应
// 说明: xiaoyou-* 类名是旧样式层 (globals.css) 的业务类, 由主控统一迁移/下线;
//       本组件只做图标统一 + 用户可见文案收敛, 不改旧层选择器。

"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { Icon } from "@/components/ui/Icon";

interface ToolCall {
  name: string;
  displayName?: string;
  args?: any;
  status: "calling" | "done" | "error";
  result?: any;
  error?: string;
  message?: string;
  latencyMs?: number;
}

interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: number;
  pending?: boolean;
  error?: boolean;
  toolCalls?: ToolCall[];
  /** 图片预览 (data URI) */
  imageUrl?: string;
}

interface XiaoyouChatProps {
  userId: string;
  candidateId?: string;
  projectId?: string;
  currentPath?: string;
}

const WELCOME_WITH_CANDIDATE = `Hi, 我是小有

我看到你在看候选人详情, 有什么想问的? 比如:
- 这个候选人合适推进到面试阶段吗?
- 下一步该跟候选人聊什么?
- 最近沟通有没有什么风险?
- 拖张简历图片给我, 我帮你 OCR 解析

我也可以帮你:
- 查今天的日程安排
- 生成入职回访计划
- 记录沟通纪要`;

const WELCOME_GENERIC = `Hi, 我是小有

我是你的 24h AI 同事, 帮你处理招聘业务。

当前是通用模式, 你可以问我:
- 简历解析 (拖图片到下方图片按钮)
- 候选人推进建议 (基于最近沟通)
- 飞书日历 / 沟通话术 / 入职跟进

进候选人详情页, 我会注入候选人上下文, 回答更准。`;

export function XiaoyouChat({ userId, candidateId, projectId, currentPath }: XiaoyouChatProps) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [imageName, setImageName] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // 自动滚到底
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  // 打开时聚焦输入框
  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (messages.length > 0) return; // 已经加载过

    const url = new URL("/api/xiaoyou/history", window.location.origin);
    if (candidateId) url.searchParams.set("candidateId", candidateId);
    else if (projectId) url.searchParams.set("projectId", projectId);

    fetch(url.toString(), { method: "GET" })
      .then((r) => r.json())
      .then((data) => {
        if (data?.messages && Array.isArray(data.messages) && data.messages.length > 0) {
          setMessages(
            data.messages.map((m: any) => ({
              id: m.id,
              role: m.role === "user" ? "user" : "assistant",
              content: m.content || "",
              createdAt: typeof m.createdAt === "number" ? m.createdAt : new Date(m.createdAt).getTime(),
              imageUrl: m.imageUrl,
              toolCalls: m.toolCalls,
            }))
          );
        } else {
          // 无历史, 显示欢迎语
          setMessages([
            {
              id: `welcome-${Date.now()}`,
              role: "assistant",
              content: candidateId ? WELCOME_WITH_CANDIDATE : WELCOME_GENERIC,
              createdAt: Date.now(),
            },
          ]);
        }
      })
      .catch((e) => {
        console.error("[xiaoyou] load history failed:", e);
        // fallback: 欢迎语
        setMessages([
          {
            id: `welcome-${Date.now()}`,
            role: "assistant",
            content: candidateId ? WELCOME_WITH_CANDIDATE : WELCOME_GENERIC,
            createdAt: Date.now(),
          },
        ]);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, candidateId, projectId]);

  const onFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      alert("只支持图片格式 (jpg/png/webp/gif)");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      alert("图片太大, 请限制在 5MB 以内");
      return;
    }
    const reader = new FileReader();
    reader.onload = (ev) => {
      const dataUrl = ev.target?.result as string;
      setImageUrl(dataUrl);
      setImageName(file.name);
    };
    reader.readAsDataURL(file);
  };

  const clearImage = () => {
    setImageUrl(null);
    setImageName(null);
    if (fileRef.current) fileRef.current.value = "";
  };

  // 发送消息
  const send = useCallback(async () => {
    const text = input.trim();
    if (!text && !imageUrl) return;
    if (streaming) return;

    setInput("");

    const userMsg: Message = {
      id: `u-${Date.now()}`,
      role: "user",
      content: text,
      createdAt: Date.now(),
      imageUrl: imageUrl || undefined,
    };
    setMessages((prev) => [...prev, userMsg]);
    const sentImageUrl = imageUrl;
    setImageUrl(null);
    setImageName(null);
    if (fileRef.current) fileRef.current.value = "";

    // assistant 占位 (流式累加)
    const aiId = `a-${Date.now()}`;
    const aiMsg: Message = {
      id: aiId,
      role: "assistant",
      content: "",
      createdAt: Date.now(),
      pending: true,
      toolCalls: [],
    };
    setMessages((prev) => [...prev, aiMsg]);
    setStreaming(true);

    try {
      const resp = await fetch("/api/xiaoyou/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: text,
          imageUrl: sentImageUrl,
          context: { userId, candidateId, projectId, currentPath },
        }),
      });

      if (!resp.ok) {
        const err = await resp.json().catch(() => ({ message: "网络错误" }));
        setMessages((prev) =>
          prev.map((m) =>
            m.id === aiId
              ? { ...m, content: `请求失败: ${err.message || `HTTP ${resp.status}`}`, pending: false, error: true }
              : m
          )
        );
        setStreaming(false);
        return;
      }

      // SSE 解析
      const reader = resp.body?.getReader();
      const decoder = new TextDecoder();
      if (!reader) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === aiId ? { ...m, content: "无响应流", pending: false, error: true } : m
          )
        );
        setStreaming(false);
        return;
      }

      let buffer = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split("\n\n");
        buffer = events.pop() || "";
        for (const evt of events) {
          const line = evt.trim();
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          try {
            const data = JSON.parse(payload);

            if (data.chunk) {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === aiId ? { ...m, content: m.content + data.chunk, pending: true } : m
                )
              );
            } else if (data.toolCall) {
              const tc: ToolCall = data.toolCall;
              setMessages((prev) =>
                prev.map((m) => {
                  if (m.id !== aiId) return m;
                  const calls = [...(m.toolCalls || [])];
                  if (tc.status === "calling") {
                    calls.push({
                      name: tc.name,
                      displayName: tc.displayName,
                      args: tc.args,
                      status: "calling",
                    });
                  } else if (tc.status === "done" || tc.status === "error") {
                    const idx = calls.findIndex((c) => c.name === tc.name && c.status === "calling");
                    if (idx >= 0) {
                      calls[idx] = {
                        ...calls[idx],
                        status: tc.status,
                        result: tc.result,
                        error: tc.error,
                        message: tc.message,
                        latencyMs: tc.latencyMs,
                      };
                    }
                  }
                  return { ...m, toolCalls: calls };
                })
              );
            } else if (data.done) {
              setMessages((prev) =>
                prev.map((m) => (m.id === aiId ? { ...m, pending: false } : m))
              );
            }
          } catch {
            // ignore parse err
          }
        }
      }
    } catch (e: any) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === aiId ? { ...m, content: `请求失败: ${e?.message || "unknown"}`, pending: false, error: true } : m
        )
      );
    } finally {
      setStreaming(false);
    }
  }, [input, imageUrl, streaming, userId, candidateId, projectId, currentPath]);

  // 回车发送
  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  };

  const newChat = async () => {
    setMessages([]);
    setImageUrl(null);
    setImageName(null);
    if (fileRef.current) fileRef.current.value = "";

    try {
      const resp = await fetch("/api/xiaoyou/history", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "clear",
          candidateId,
          projectId,
        }),
      });
      if (!resp.ok) {
        console.error("[xiaoyou] clear history failed:", await resp.text());
      }
    } catch (e) {
      console.error("[xiaoyou] clear history network err:", e);
    }

    // 重新显示欢迎语
    setMessages([
      {
        id: `welcome-${Date.now()}`,
        role: "assistant",
        content: candidateId ? WELCOME_WITH_CANDIDATE : WELCOME_GENERIC,
        createdAt: Date.now(),
      },
    ]);
  };

  // 工具调用只显示对外名称, 不暴露内部工具标识
  const toolLabel = (tc: ToolCall) => tc.displayName || "业务工具";

  return (
    <>
      {/* 浮动按钮 */}
      {!open && (
        <button onClick={() => setOpen(true)} className="xiaoyou-fab" title="问问小有" aria-label="问问小有">
          <Icon name="chat" size={20} />
        </button>
      )}

      {/* Chat panel */}
      {open && (
        <div className="xiaoyou-panel">
          {/* 顶栏 */}
          <div className="xiaoyou-header">
            <div className="xiaoyou-avatar">小有</div>
            <div className="xiaoyou-meta">
              <div className="xiaoyou-name">小有 · Copilot</div>
              <div className="xiaoyou-context-tag">
                {candidateId
                  ? "已注入候选人上下文"
                  : projectId
                    ? "已注入项目上下文"
                    : "通用模式"}
              </div>
            </div>
            <div className="xiaoyou-actions">
              <button onClick={newChat} className="xiaoyou-icon-btn" title="新对话 (清空历史)" aria-label="新对话">
                <Icon name="refresh" size={14} />
              </button>
              <button onClick={() => setOpen(false)} className="xiaoyou-icon-btn" title="收起" aria-label="收起">
                <Icon name="close" size={14} />
              </button>
            </div>
          </div>

          {/* 消息列表 */}
          <div className="xiaoyou-messages">
            {messages.length === 0 && <div className="xiaoyou-empty">开始聊吧 ~</div>}
            {messages.map((m) => (
              <div key={m.id} className={`xiaoyou-msg xiaoyou-msg-${m.role}`}>
                {m.role === "assistant" && m.toolCalls && m.toolCalls.length > 0 && (
                  <div className="xiaoyou-tool-calls">
                    {m.toolCalls.map((tc, i) => (
                      <div key={i} className={`xiaoyou-tool-call xiaoyou-tool-${tc.status}`}>
                        {tc.status === "calling" && (
                          <span>调用中 · {toolLabel(tc)}...</span>
                        )}
                        {tc.status === "done" && (
                          <span className="xiaoyou-tool-done">
                            <Icon name="check-circle" size={12} />
                            {toolLabel(tc)} 完成 · {tc.latencyMs || 0}ms
                          </span>
                        )}
                        {tc.status === "error" && (
                          <span className="xiaoyou-tool-error" title={tc.message}>
                            <Icon name="x-circle" size={12} />
                            {toolLabel(tc)} 失败: {tc.error || "未知错误"}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {/* 用户上传的图片 */}
                {m.imageUrl && (
                  <div className="xiaoyou-msg-image">
                    <img src={m.imageUrl} alt="附件" />
                  </div>
                )}
                <div className="xiaoyou-bubble">
                  {m.content || (m.pending ? "▍" : "")}
                </div>
                {m.error && <div className="xiaoyou-msg-error">本次回复异常, 可重试</div>}
              </div>
            ))}
            <div ref={messagesEndRef} />
          </div>

          {/* 图片预览 (发送前) */}
          {imageUrl && (
            <div className="xiaoyou-image-preview">
              <img src={imageUrl} alt="预览" />
              <div className="xiaoyou-image-info">
                <span className="xiaoyou-image-name">{imageName || "图片"}</span>
                <button onClick={clearImage} className="xiaoyou-image-clear" title="移除图片" aria-label="移除图片">
                  <Icon name="close" size={12} />
                </button>
              </div>
            </div>
          )}

          {/* 输入区 */}
          <div className="xiaoyou-input-bar">
            {/* 图片上传按钮 */}
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              onChange={onFileChange}
              className="uim-xy-filehidden"
              id="xiaoyou-file-input"
            />
            <label htmlFor="xiaoyou-file-input" className="xiaoyou-icon-btn" title="上传图片 (OCR 简历)" aria-label="上传图片 (OCR 简历)">
              <Icon name="link" size={16} />
            </label>
            <textarea
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={
                streaming
                  ? "小有在思考..."
                  : imageUrl
                    ? "描述这张图, 或直接点发送 (OCR)"
                    : "问小有点什么? Enter 发送, Shift+Enter 换行"
              }
              rows={2}
              disabled={streaming}
              className="xiaoyou-input"
            />
            <button
              onClick={send}
              disabled={(!input.trim() && !imageUrl) || streaming}
              className="xiaoyou-send"
            >
              {streaming ? "..." : "发送"}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
