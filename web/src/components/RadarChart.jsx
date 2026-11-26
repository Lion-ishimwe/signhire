export const CLUSTER_COLORS = ['#3B82F6', '#EC4899', '#22C55E', '#A855F7', '#F59E0B', '#14B8A6', '#EF4444', '#6366F1']

// Radar ("spider") chart of a psychometric profile. One filled run per group
// of consecutive dimensions sharing a cluster, so the groups read as colours.
// dims: [{ id, name, cluster, score10 }]
const PAD = 130 // room for axis labels outside the outer ring

export default function RadarChart({ dims, size = 520 }) {
  const n = dims.length
  if (!n) return null
  const clusters = [...new Set(dims.map((d) => d.cluster || ''))]
  const colorOf = (c) => CLUSTER_COLORS[clusters.indexOf(c || '') % CLUSTER_COLORS.length]
  const cx = size / 2, cy = size / 2, R = size / 2 - 40
  const short = (name) => (name.length > 26 ? `${name.slice(0, 25)}…` : name)
  const ang = (i) => -Math.PI / 2 + (2 * Math.PI * i) / n
  const pt = (i, r) => [cx + Math.cos(ang(i)) * r, cy + Math.sin(ang(i)) * r]
  const runs = []
  for (let i = 0; i < n;) {
    let j = i
    while (j + 1 < n && (dims[j + 1].cluster || '') === (dims[i].cluster || '')) j++
    runs.push({ from: i, to: j, color: colorOf(dims[i].cluster) })
    i = j + 1
  }
  const points = dims.map((d, i) => pt(i, (R * (d.score10 || 0)) / 10))

  return (
    <svg className="radar" viewBox={`${-PAD} -20 ${size + 2 * PAD} ${size + 40}`} role="img" aria-label="Profile radar chart">
      {[2, 4, 6, 8, 10].map((k) => (
        <circle key={k} cx={cx} cy={cy} r={(R * k) / 10} fill="none" stroke="var(--border)" strokeWidth={k === 10 ? 1.2 : 0.8} strokeDasharray={k === 10 ? undefined : '3 3'} />
      ))}
      {dims.map((_, i) => { const [x, y] = pt(i, R); return <line key={i} x1={cx} y1={cy} x2={x} y2={y} stroke="var(--border)" strokeWidth="0.8" /> })}
      {runs.map((run, k) => {
        const d = ['M', cx, cy, ...points.slice(run.from, run.to + 1).flatMap(([x, y]) => ['L', x, y]), 'Z'].join(' ')
        return <path key={k} d={d} fill={run.color} fillOpacity="0.32" stroke="none" />
      })}
      <polygon points={points.map((p) => p.join(',')).join(' ')} fill="none" stroke="var(--text-dim)" strokeWidth="1.2" />
      {points.map(([x, y], i) => <circle key={i} cx={x} cy={y} r="3" fill={colorOf(dims[i].cluster)} />)}
      {dims.map((d, i) => {
        const a = ang(i)
        const [x, y] = pt(i, R + 12)
        const cos = Math.cos(a), sin = Math.sin(a)
        const anchor = cos > 0.2 ? 'start' : cos < -0.2 ? 'end' : 'middle'
        const dy = sin < -0.2 ? -4 : sin > 0.2 ? 12 : 4
        return (
          <text key={d.id} x={x} y={y + dy} textAnchor={anchor} fontSize="11" fontWeight="600" fill="var(--text)">
            {short(d.name)} <tspan fill="var(--text-dim)" fontWeight="500">({d.score10 ?? 'n/a'})</tspan>
          </text>
        )
      })}
    </svg>
  )
}
