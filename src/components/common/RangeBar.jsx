// Low-to-high range bar with a marker for the current value. Numbers are passed pre-formatted.

export default function RangeBar({ low, high, value, lowLabel, highLabel }) {
  const valid = [low, high, value].every((n) => typeof n === 'number' && Number.isFinite(n)) && high > low
  const pct = valid ? Math.min(100, Math.max(0, ((value - low) / (high - low)) * 100)) : null
  return (
    <div className="range-bar" title="Day low – current – day high">
      <div className="range-bar-track">
        {pct !== null && <span className="range-bar-marker" style={{ left: `${pct}%` }} />}
      </div>
      <div className="range-bar-labels">
        <span className="neg">{lowLabel}</span>
        <span className="pos">{highLabel}</span>
      </div>
    </div>
  )
}
