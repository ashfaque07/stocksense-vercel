// Modal that shows the % change history for a single trending stock, with one
// row per refresh (time + % change + LTP).

import { useMemo, useState } from 'react'
import { ICONS } from '../constants/ui.js'
import Modal from './Modal.jsx'
import SegmentedControl from './common/SegmentedControl.jsx'
import { fmtNum, fmtCount, fmtCompact, fmtTime } from '../utils/format.js'

// History timeframes: keep one point per N minutes. 'all' shows every refresh.
const TIMEFRAMES = [
  { value: 'all', label: 'All', minutes: 0 },
  { value: '5', label: '5 min', minutes: 5 },
  { value: '10', label: '10 min', minutes: 10 },
  { value: '15', label: '15 min', minutes: 15 }
]

// Allow a little jitter: refreshes land a few seconds either side of the cadence.
const TOLERANCE_MS = 30 * 1000

// Downsample chronological history so kept points are at least `minutes` apart.
// The first point is always kept, and so is the latest one (the current state).
function sampleHistory(history, minutes) {
  if (!minutes || history.length < 3) return history
  const gap = minutes * 60 * 1000 - TOLERANCE_MS
  const kept = []
  let lastT = -Infinity
  history.forEach((h) => {
    const t = new Date(h.time).getTime()
    if (!Number.isFinite(t) || t - lastT >= gap) {
      kept.push(h)
      if (Number.isFinite(t)) lastT = t
    }
  })
  const last = history[history.length - 1]
  if (kept[kept.length - 1] !== last) kept.push(last)
  return kept
}

// Turnover (₹ lakh) with its share of market cap (₹), e.g. "92.23Cr (4.5%)".
const fmtTurnover = (turnover, marketCap) => {
  if (turnover == null) return '—'
  const text = fmtCompact(turnover)
  if (!marketCap) return text
  return `${text} (${((turnover * 1e5 / marketCap) * 100).toFixed(2)}%)`
}

export default function TrendingHistoryModal({ stock, onClose }) {
  const [frame, setFrame] = useState('all')
  const allHistory = stock?.history
  const minutes = TIMEFRAMES.find((t) => t.value === frame)?.minutes ?? 0
  const history = useMemo(() => sampleHistory(allHistory || [], minutes), [allHistory, minutes])

  if (!stock) return null

  const total = (allHistory || []).length
  const up = (stock.percentChange ?? 0) >= 0

  return (
    <Modal title={`${stock.symbol} · Details`} onClose={onClose}>
      <dl className="trending-details">
        <div>
          <dt>LTP</dt>
          <dd>
            {fmtNum(stock.ltp)}{' '}
            <span className={up ? 'pos' : 'neg'}>
              ({up ? ICONS.up : ICONS.down} {fmtNum(stock.percentChange)}%)
            </span>
          </dd>
        </div>
        <div>
          <dt>VWAP</dt>
          <dd>{fmtNum(stock.vwap)}</dd>
        </div>
        <div>
          <dt>Day Range</dt>
          <dd>
            <span className="neg" title="Day Low">L {fmtNum(stock.low)}</span>{' - '}
            <span className="pos" title="Day High">H {fmtNum(stock.high)}</span>
          </dd>
        </div>
        <div>
          <dt>Circuit</dt>
          <dd>
            <span className="neg" title="Circuit Low">L {fmtNum(stock.lowerCircuit)}</span>{' - '}
            <span className="pos" title="Circuit High">H {fmtNum(stock.upperCircuit)}</span>
          </dd>
        </div>
        <div>
          <dt>Open</dt>
          <dd>{fmtNum(stock.open)}</dd>
        </div>
        <div>
          <dt>Prev Close</dt>
          <dd>{fmtNum(stock.prevClose)}</dd>
        </div>
        <div>
          <dt>Volume</dt>
          <dd>{fmtCount(stock.volume)}</dd>
        </div>
        <div>
          <dt title="Turnover (₹) and Turnover / Market Cap %">TO (TO/MC)</dt>
          <dd>{fmtTurnover(stock.turnover, stock.marketCap)}</dd>
        </div>
        <div>
          <dt>Created</dt>
          <dd>{fmtTime(stock.createdAt)}</dd>
        </div>
        <div>
          <dt>Modified</dt>
          <dd>{fmtTime(stock.modifiedAt)}</dd>
        </div>
        <div>
          <dt>Market Cap</dt>
          <dd>{fmtCount(stock.marketCap)}</dd>
        </div>
        <div>
          <dt>Recommended At</dt>
          <dd>{stock.aiRecommendedAt ? fmtTime(stock.aiRecommendedAt) : '—'}</dd>
        </div>
      </dl>

      <div className="history-head">
        <h4 className="trending-details-head">
          History{total > 0 && <span className="history-count"> ({history.length}{history.length !== total ? ` of ${total}` : ''})</span>}
        </h4>
        {total > 0 && (
          <SegmentedControl
            id="history-timeframe"
            label="History timeframe"
            options={TIMEFRAMES}
            value={frame}
            onChange={setFrame}
          />
        )}
      </div>
      {!history.length ? (
        <p className="info">No history recorded yet for this stock.</p>
      ) : (
        <div className="trending-table-wrap history-scroll">
            <table className="trending-table" style={{ minWidth: 'auto' }}>
              <thead>
                <tr>
                  <th>#</th>
                  <th>Time</th>
                  <th>LTP (Change %)</th>
                  <th>VWAP</th>
                  <th title="Turnover (₹) and Turnover / Market Cap %">TO (TO/MC)</th>
                </tr>
              </thead>
              <tbody>
                {history.map((h, i) => {
                  const up = (h.percentChange ?? 0) >= 0
                  return (
                    <tr key={h.time || i}>
                      <td className="muted">{i + 1}</td>
                      <td>{fmtTime(h.time)}</td>
                      <td>
                        {fmtNum(h.ltp)}{' '}
                        <span className={up ? 'pos' : 'neg'}>
                          ({up ? ICONS.up : ICONS.down} {fmtNum(h.percentChange)}%)
                        </span>
                      </td>
                      <td>
                        <span className={h.vwap == null || h.ltp == null ? '' : h.ltp >= h.vwap ? 'pos' : 'neg'}>
                          {fmtNum(h.vwap)}
                        </span>
                      </td>
                      <td>{fmtTurnover(h.turnover, stock.marketCap)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
      )}
    </Modal>
  )
}
