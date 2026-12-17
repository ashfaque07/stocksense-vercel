// Summary tile: icon, label, big value and optional sub-line.
// tone: icon tint (green | purple | neutral). valueTone: colours the value (pos | neg).

export default function MetricCard({ icon, label, value, sub, tone = 'neutral', valueTone = '' }) {
  return (
    <div className="metric-card">
      {icon && <span className={`metric-icon tone-${tone}`} aria-hidden="true">{icon}</span>}
      <div className="metric-body">
        <span className="metric-label">{label}</span>
        <span className={`metric-value ${valueTone}`}>{value}</span>
        {sub && <span className="metric-sub">{sub}</span>}
      </div>
    </div>
  )
}
