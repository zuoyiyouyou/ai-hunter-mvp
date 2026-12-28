/**
 * 简历文本可读性闸门。
 *
 * 动机 (2026-11-28): 批次 3 的 49 份里有 1 份 (张晓波) 是 PDF 用了 Type3 子集字体,
 * pdf-parse 抽出来的是**字形索引**而不是文字 —— 整份 3013 字里一个汉字都没有,
 * 却塞了 421 个控制字符, 还夹着 `0123456789:;<=>?@ABCDEFGHIJKLMN` 这种码点连续递增的串。
 *
 * 处理这种输入时, 生产链路会:
 *   1) `text.length < 5` 的闸门放它过去 (3013 字, 当然过关);
 *   2) 花 2-4 次 LLM 调用 (快模式 + 深思兜底) 去解析一堆乱码;
 *   3) 拿到空 schema, 只在服务端 console.error 一行;
 *   4) 用户侧看到的是"AI 没解析出来", 以为重试或换个模型就能好。
 *
 * 所以要在**送模型之前**就判定"这份文件抽不出文字", 直接把原因说出来。
 * 这比任何 prompt 优化都有效: 乱码不是模型能力问题, 是文件问题。
 *
 * 为什么阈值定得这么保守: 误判的代价远大于漏判 ——
 * 漏判只是继续走原来的流程 (浪费 2 次调用), 误判会把一份**能解析的好简历**直接拒掉。
 * 所以要求**至少命中 2 个独立信号**才算不可读, 单一信号一律放行。
 */

/** 判定的最小长度: 低于此长度只看是否为空, 不做乱码判断 (样本太短, 统计量没意义) */
const MIN_LEN_FOR_GARBLE_CHECK = 200;

/** 控制字符占比阈值。正常简历为 0; 张晓波那份 14% */
const CONTROL_RATIO_MAX = 0.02;

/** 码点连续递增的最长串阈值。正常简历 ≤ 3; 字形索引乱码 19 */
const SEQ_RUN_MAX = 12;

/** 汉字占比低于此值算"没有中文"信号。注意这只是信号之一, 单独不构成不可读 */
const CJK_RATIO_LOW = 0.1;

export interface ResumeTextQuality {
  ok: boolean;
  /** 不可读原因标记, 可直接落日志/回传前端; ok=true 时为 null */
  issue: string | null;
  /** 诊断用统计量, 便于事后复盘阈值是否合理 */
  stats: {
    length: number;
    cjkRatio: number;
    controlRatio: number;
    seqRun: number;
    signals: string[];
  };
}

/** 最长"码点连续递增"串长度 —— Type3 字形索引乱码的指纹 */
export function longestSequentialRun(text: string): number {
  let best = 1;
  let cur = 1;
  for (let i = 1; i < text.length; i++) {
    if (text.charCodeAt(i) === text.charCodeAt(i - 1) + 1) {
      cur++;
      if (cur > best) best = cur;
    } else {
      cur = 1;
    }
  }
  return best;
}

/**
 * 判定简历文本是否"根本抽不出文字"。
 *
 * 返回 ok=false 时, 调用方应直接把原因记进解析结果, **不要**再去调模型。
 */
export function assessResumeText(text: string): ResumeTextQuality {
  const raw = text || "";
  const length = raw.length;
  const empty: ResumeTextQuality = {
    ok: false,
    issue: "empty_content",
    stats: { length, cjkRatio: 0, controlRatio: 0, seqRun: 0, signals: ["empty"] },
  };
  if (length < 5) return empty;

  // 统计
  const cjk = (raw.match(/[\u4e00-\u9fff]/g) || []).length;
  const ctrl = (raw.match(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g) || []).length;
  const cjkRatio = cjk / length;
  const controlRatio = ctrl / length;
  const seqRun = longestSequentialRun(raw);

  const signals: string[] = [];
  if (length >= MIN_LEN_FOR_GARBLE_CHECK) {
    if (cjkRatio < CJK_RATIO_LOW) signals.push("no_cjk");
    if (controlRatio > CONTROL_RATIO_MAX) signals.push("control_chars");
    if (seqRun >= SEQ_RUN_MAX) signals.push("sequential_codepoints");
  }

  const stats = { length, cjkRatio, controlRatio, seqRun, signals };

  // 至少 2 个独立信号才判死。单一信号 (比如纯英文简历只有 no_cjk) 一律放行。
  if (signals.length >= 2) {
    return { ok: false, issue: "unreadable_text_encoding", stats };
  }
  return { ok: true, issue: null, stats };
}

/** 便于日志一行打全 */
export function formatQualityStats(q: ResumeTextQuality): string {
  const s = q.stats;
  return (
    `len=${s.length} cjk=${(s.cjkRatio * 100).toFixed(0)}% ` +
    `ctrl=${(s.controlRatio * 100).toFixed(1)}% seqRun=${s.seqRun} ` +
    `signals=[${s.signals.join(",")}]`
  );
}
