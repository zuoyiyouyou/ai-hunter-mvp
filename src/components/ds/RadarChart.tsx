// AI Hunter · 设计系统 · 雷达图 (2026-11-27)
//
// 用途: 人才画像四维可视化 (基础条件 / 专业能力 / 职业特质 / 成长潜力)
// 设计约束 (维护者 UI 铁律):
//   - 纯 SVG, 颜色全部走 CSS 变量, 零硬编码 hex
//   - 无渐变 / 无毛玻璃 / 无 emoji
//   - 服务端渲染友好 (无 hooks / 无 window 依赖)
//   - null 值按 0 绘制, 但标签标 "—", 不伪造分数
//
// 用法:
//   <RadarChart data={[{label:"基础条件",value:72},...]} benchmark={65} />
//
// 关联: src/app/advisor/candidates/[id]/TalentProfileCard.tsx

export interface RadarDatum {
  label: string;
  /** 0-100, null 表示无数据 */
  value: number | null;
}

export interface RadarChartProps {
  data: RadarDatum[];
  /** 参考基准线 (0-100), 不传则不画 */
  benchmark?: number | null;
  /** 画布边长 */
  size?: number;
  /** 中心留白比例 */
  innerRatio?: number;
}

function polar(cx: number, cy: number, r: number, angleDeg: number): [number, number] {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
}

function polygonPoints(cx: number, cy: number, r: number, n: number, values: number[]): string {
  const step = 360 / Math.max(1, n);
  return values
    .map((v, i) => {
      const [x, y] = polar(cx, cy, (Math.max(0, Math.min(100, v)) / 100) * r, i * step);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}

export default function RadarChart({
  data,
  benchmark = null,
  size = 300,
  innerRatio = 0.16,
}: RadarChartProps) {
  const n = Math.max(3, data.length || 4);
  const cx = size / 2;
  const cy = size / 2;
  const r = (size / 2) * (1 - innerRatio * 2.2);
  const step = 360 / n;
  const rings = [25, 50, 75, 100];

  const values = data.map((d) => (d.value === null ? 0 : d.value));
  const hasAny = data.some((d) => d.value !== null);

  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label="人才画像四维雷达图"
      className="uim-radar-svg"
      style={{ maxWidth: size }}
    >
      {/* 同心网格 */}
      {rings.map((ring) => (
        <polygon
          key={ring}
          points={polygonPoints(cx, cy, r, n, Array(n).fill(ring))}
          fill="none"
          stroke="var(--ds-divider)"
          strokeWidth={ring === 100 ? 1.2 : 0.8}
        />
      ))}

      {/* 轴线 */}
      {data.map((_, i) => {
        const [x, y] = polar(cx, cy, r, i * step);
        return (
          <line
            key={`axis-${i}`}
            x1={cx}
            y1={cy}
            x2={x}
            y2={y}
            stroke="var(--ds-divider)"
            strokeWidth={0.8}
          />
        );
      })}

      {/* 参考基准线 */}
      {benchmark !== null && benchmark > 0 && (
        <polygon
          points={polygonPoints(cx, cy, r, n, Array(n).fill(benchmark))}
          fill="none"
          stroke="var(--warning)"
          strokeWidth={1.1}
          strokeDasharray="4 3"
          opacity={0.75}
        />
      )}

      {/* 数据面 */}
      {hasAny && (
        <>
          <polygon
            points={polygonPoints(cx, cy, r, n, values)}
            fill="var(--ds-accent)"
            fillOpacity={0.14}
            stroke="var(--ds-accent)"
            strokeWidth={1.8}
            strokeLinejoin="round"
          />
          {values.map((v, i) => {
            const [x, y] = polar(cx, cy, (Math.max(0, Math.min(100, v)) / 100) * r, i * step);
            return <circle key={`dot-${i}`} cx={x} cy={y} r={3} fill="var(--ds-accent)" />;
          })}
        </>
      )}

      {/* 轴标签 + 数值 */}
      {data.map((d, i) => {
        const angle = i * step;
        const [lx, ly] = polar(cx, cy, r + 26, angle);
        const cos = Math.cos(((angle - 90) * Math.PI) / 180);
        const anchor = Math.abs(cos) < 0.25 ? "middle" : cos > 0 ? "start" : "end";
        return (
          <g key={`label-${i}`}>
            <text
              x={lx}
              y={ly}
              textAnchor={anchor}
              dominantBaseline="middle"
              fontSize={11}
              fill="var(--ds-text-2)"
            >
              {d.label}
            </text>
            <text
              x={lx}
              y={ly + 14}
              textAnchor={anchor}
              dominantBaseline="middle"
              fontSize={12}
              fontWeight={600}
              fill="var(--ds-text-1)"
            >
              {d.value === null ? "—" : d.value}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
