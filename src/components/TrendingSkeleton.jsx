// Loading placeholder that mirrors the Trending layout: summary cards, the panel
// header, the desktop table (same columns) and the mobile cards, plus the footer.
// Keeping the same structure and sizes avoids layout shift when real data arrives.

import Panel from './common/Panel.jsx'

const COLUMNS = [
  ['#', ''],
  ['Symbol', 'ta-left'],
  ['LTP / Change', ''],
  ['Open / Prev', ''],
  ['Day range', 'ta-left'],
  ['Circuit', 'col-circuit'],
  ['VWAP', ''],
  ['Volume', ''],
  ['Market cap', '']
]

// Slightly varied widths so the rows do not look like a uniform block.
const SYMBOL_W = [92, 70, 84, 60, 98, 76, 88, 66, 80, 72]

const Bar = ({ w, h = 14, className = '' }) => (
  <span className={`skeleton sk-bar ${className}`} style={{ width: w, height: h }} />
)

function MetricSkeleton() {
  return (
    <div className="metric-card" aria-hidden="true">
      <span className="metric-icon skeleton" />
      <div className="metric-body">
        <Bar w={110} h={14} />
        <Bar w={84} h={28} className="sk-gap" />
      </div>
    </div>
  )
}

function TableRow({ index }) {
  return (
    <tr className="skeleton-row">
      <td><Bar w={14} h={12} /></td>
      <td className="ta-left"><Bar w={SYMBOL_W[index % SYMBOL_W.length]} h={16} /></td>
      <td>
        <div className="stack">
          <Bar w={72} h={16} />
          <Bar w={54} h={12} />
        </div>
      </td>
      <td>
        <div className="stack">
          <Bar w={48} h={13} />
          <Bar w={48} h={13} />
        </div>
      </td>
      <td className="range-cell">
        <Bar w="100%" h={6} className="sk-pill" />
        <div className="sk-range-labels">
          <Bar w={38} h={11} />
          <Bar w={38} h={11} />
        </div>
      </td>
      <td className="col-circuit">
        <div className="stack stack-left">
          <Bar w={64} h={13} />
          <Bar w={64} h={13} />
        </div>
      </td>
      <td><Bar w={52} h={14} /></td>
      <td><Bar w={52} h={14} /></td>
      <td><Bar w={64} h={14} /></td>
    </tr>
  )
}

function CardSkeleton() {
  return (
    <li className="stock-card skeleton-card" aria-hidden="true">
      <div className="stock-card-main">
        <span className="rank-badge skeleton" />
        <span className="stock-card-sym"><Bar w={110} h={20} /></span>
        <div className="stock-card-price">
          <Bar w={72} h={20} />
          <Bar w={52} h={16} />
        </div>
      </div>
      <div className="stock-card-grid">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="stock-card-cell">
            <Bar w={92} h={12} />
            <Bar w={i % 2 ? 84 : 104} h={18} className="sk-gap" />
          </div>
        ))}
      </div>
      <div className="stock-card-foot">
        <Bar w={190} h={12} />
      </div>
    </li>
  )
}

export default function TrendingSkeleton({ rows = 10, cards = 5 }) {
  return (
    <div className="trending-skeleton" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading trending stocks</span>

      <div className="metric-grid">
        {Array.from({ length: 4 }).map((_, i) => (
          <MetricSkeleton key={i} />
        ))}
      </div>

      <Panel
        className="has-cards"
        title="Trending Stocks"
        icon="&#9776;"
        actions={
          <>
            <Bar w={240} h={38} className="sk-field sk-search" />
            <Bar w={130} h={38} className="sk-field" />
          </>
        }
      >
        <ul className="stock-cards">
          {Array.from({ length: cards }).map((_, i) => (
            <CardSkeleton key={i} />
          ))}
        </ul>

        <div className="trending-table-wrap">
          <table className="trending-table trending-main" aria-hidden="true">
            <thead>
              <tr>
                {COLUMNS.map(([label, cls]) => (
                  <th key={label} className={cls}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: rows }).map((_, r) => (
                <TableRow key={r} index={r} />
              ))}
            </tbody>
          </table>
        </div>

        <div className="pagination" aria-hidden="true">
          <Bar w={150} h={16} />
          <div className="pagination-controls">
            <Bar w={104} h={40} className="sk-field" />
            <Bar w={40} h={40} className="sk-field" />
            <Bar w={40} h={40} className="sk-field" />
            <Bar w={72} h={40} className="sk-field" />
          </div>
        </div>
      </Panel>
    </div>
  )
}
