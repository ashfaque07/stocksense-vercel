// Live trending stocks page: NSE top gainers / losers (All Securities).

import { useEffect, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { useTrending } from '../hooks/useTrending.js'
import { useTrendingAnalysis } from '../hooks/useTrendingAnalysis.js'
import TrendingHistoryModal from './TrendingHistoryModal.jsx'
import TrendingSkeleton from './TrendingSkeleton.jsx'
import Modal from './Modal.jsx'
import MetricCard from './common/MetricCard.jsx'
import Icon from './common/Icon.jsx'
import Pagination from './common/Pagination.jsx'
import Panel from './common/Panel.jsx'
import SearchInput from './common/SearchInput.jsx'
import RangeBar from './common/RangeBar.jsx'
import { ICONS } from '../constants/ui.js'
import { MD_COMPONENTS } from '../constants/markdown.jsx'
import { fmtNum, fmtCount, fmtCompact, fmtTime, fmtDate } from '../utils/format.js'

// Rows per page (default 10).
const PAGE_SIZE = 10

const SORT_OPTIONS = [
  ['ai', 'AI recommended'],
  ['symbol', 'Symbol'],
  ['ltp', '% change'],
  ['open', 'Open'],
  ['prev', 'Prev close'],
  ['vwap', 'VWAP'],
  ['volume', 'Volume'],
  ['turnover', 'Turnover'],
  ['marketCap', 'Market cap'],
  ['created', 'Created'],
  ['modified', 'Modified']
]

// Join two formatted values, collapsing to a single dash when both are empty.
const joinVals = (a, b, sep) => (a === '—' && b === '—' ? '—' : `${a}${sep}${b}`)

export default function TrendingStocks() {
  const {
    type,
    setType,
    stocks,
    timestamp,
    dayStartedAt,
    updatedAt,
    marketOpen,
    loading,
    refreshing,
    error,
    reload
  } = useTrending()

  const [selected, setSelected] = useState(null)
  const [sort, setSort] = useState({ key: null, dir: 'asc' })
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)

  const {
    result: bestPick,
    streaming: analyzing,
    error: analyzeError,
    analyze: analyzeBest,
    reset: resetBest
  } = useTrendingAnalysis()

  // Close the best-pick modal when Escape is pressed.
  useEffect(() => {
    if (!bestPick && !analyzeError) return
    const onKeyDown = (e) => {
      if (e.key === 'Escape') resetBest()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [bestPick, analyzeError, resetBest])

  // Toggle sort: first click ascending, second descending, third clears.
  const onSort = (key) => {
    setSort((prev) => {
      if (prev.key !== key) return { key, dir: 'asc' }
      if (prev.dir === 'asc') return { key, dir: 'desc' }
      return { key: null, dir: 'asc' }
    })
  }

  // Value accessors per sortable column.
  const sortValue = (s, key) => {
    switch (key) {
      case 'ai': return s.aiRecommended ? 0 : 1 // ascending puts AI picks first
      case 'symbol': return (s.symbol ?? '').toString().toLowerCase()
      case 'ltp': return s.percentChange
      case 'open': return s.open
      case 'prev': return s.prevClose
      case 'volume': return s.volume
      case 'turnover': return s.turnover
      case 'marketCap': return s.marketCap
      case 'vwap': return s.vwap
      case 'created': return s.createdAt ? new Date(s.createdAt).getTime() : null
      case 'modified': return s.modifiedAt ? new Date(s.modifiedAt).getTime() : null
      default: return null
    }
  }

  const sortedStocks = (() => {
    if (!sort.key) return stocks
    const mul = sort.dir === 'asc' ? 1 : -1
    return [...stocks].sort((a, b) => {
      const av = sortValue(a, sort.key)
      const bv = sortValue(b, sort.key)
      const aEmpty = av === null || av === undefined || av === '' || Number.isNaN(av)
      const bEmpty = bv === null || bv === undefined || bv === '' || Number.isNaN(bv)
      if (aEmpty && bEmpty) return 0
      if (aEmpty) return 1
      if (bEmpty) return -1
      if (typeof av === 'string' || typeof bv === 'string') {
        return String(av).localeCompare(String(bv)) * mul
      }
      return (av - bv) * mul
    })
  })()

  const pcts = stocks.filter((s) => typeof s.percentChange === 'number')
  const topStock = pcts.length
    ? pcts.reduce((a, b) => ((type === 'losers' ? b.percentChange < a.percentChange : b.percentChange > a.percentChange) ? b : a))
    : null
  const aiCount = stocks.filter((s) => s.aiRecommended).length

  const q = query.trim().toLowerCase()
  const shownStocks = q ? sortedStocks.filter((s) => (s.symbol ?? '').toLowerCase().includes(q)) : sortedStocks

  // Pagination: back to page 1 whenever the list or its order changes.
  useEffect(() => {
    setPage(1)
  }, [type, query, sort.key, sort.dir])
  const pageCount = Math.max(1, Math.ceil(shownStocks.length / PAGE_SIZE))
  const currentPage = Math.min(page, pageCount)
  const pageStart = (currentPage - 1) * PAGE_SIZE
  const pagedStocks = shownStocks.slice(pageStart, pageStart + PAGE_SIZE)

  const sortIcon = (key) => (sort.key === key ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : '')

  return (
    <section className="trending">
      <div className="trending-head">
        <div className="trending-tabs">
          <button className={`trend-tab ${type === 'gainers' ? 'active' : ''}`} onClick={() => setType('gainers')}>
            <Icon name="rocket" size={18} /> Top Gainers
          </button>
          <button className={`trend-tab ${type === 'losers' ? 'active' : ''}`} onClick={() => setType('losers')}>
            <Icon name="trendDown" size={18} /> Top Losers
          </button>
        </div>
        <div className="trending-meta">
          {loading ? (
            <span className="skeleton skeleton-pill" style={{ width: 220, height: 16 }} />
          ) : (
            <>
              {marketOpen ? (
                <span className="badge" title="NSE market is open">Live</span>
              ) : (
                <span className="market-status closed" title="NSE market is closed">
                  <span className="market-dot" />
                  Closed
                </span>
              )}
              <div className="trending-times">
                {(timestamp || updatedAt) && (
                  <span className="trending-time">NSE {timestamp ? timestamp : fmtDate(updatedAt)}</span>
                )}
                {updatedAt && <span className="trending-time">Updated {fmtTime(updatedAt)}</span>}
              </div>
            </>
          )}
        </div>
        <div className="trend-actions">
          <button
            className="trend-ai-btn"
            onClick={() => analyzeBest(type, stocks)}
            disabled={analyzing || loading || !stocks.length}
          >
            {analyzing ? 'Analyzing…' : (<><Icon name="sparkles" size={18} /> AI Best Pick</>)}
          </button>
          <button className="trend-refresh" onClick={reload} disabled={loading || refreshing}>
            <Icon name="refresh" size={18} /> {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>

      {error && <p className="error">{error}</p>}
      {!error && !loading && !stocks.length && (
        <p className="info">No trending stocks available right now.</p>
      )}

      {!!stocks.length && (
        <div className="metric-grid">
          <MetricCard icon={<Icon name="coins" size={24} />} tone="green" label="Market movers" value={stocks.length} />
          <MetricCard
            icon={<Icon name="trendUp" size={24} />}
            tone="green"
            label={type === 'losers' ? 'Top loss' : 'Top gain'}
            value={topStock ? `${topStock.percentChange >= 0 ? '+' : ''}${fmtNum(topStock.percentChange)}%` : '—'}
            valueTone={topStock ? (topStock.percentChange >= 0 ? 'pos' : 'neg') : ''}
            sub={topStock?.symbol}
          />
          <MetricCard icon={<Icon name="sparkles" size={24} />} tone="purple" label="AI highlighted" value={aiCount} />
          <MetricCard icon={<Icon name="clock" size={24} />} tone="neutral" label="Last updated" value={updatedAt ? fmtTime(updatedAt) : '—'} />
        </div>
      )}

      {loading && !stocks.length ? (
        <TrendingSkeleton />
      ) : (
        !!stocks.length && (
          <Panel
            className="has-cards"
            title="Trending Stocks"
            icon="☰"
            actions={
              <>
                <SearchInput
                  id="trending-search"
                  value={query}
                  onChange={setQuery}
                  placeholder="Search symbol (e.g. KITEX)"
                  label="Search trending symbol"
                />
                <label className="select-field">
                  <span className="sr-only">Sort by</span>
                  <select
                    id="trending-sort"
                    value={sort.key ?? ''}
                    onChange={(e) => setSort({ key: e.target.value || null, dir: 'asc' })}
                    aria-label="Sort by"
                  >
                    <option value="">Sort: default</option>
                    {SORT_OPTIONS.map(([k, label]) => (
                      <option key={k} value={k}>{label}</option>
                    ))}
                  </select>
                </label>
              </>
            }
          >
            {!shownStocks.length && <p className="info">No symbols match “{query}”.</p>}

            <ul className="stock-cards">
              {pagedStocks.map((s, i) => {
                const up = (s.percentChange ?? 0) >= 0
                const cells = [
                  ['Open / Prev close', joinVals(fmtNum(s.open), fmtNum(s.prevClose), ' / ')],
                  ['Day range (L–H)', joinVals(fmtNum(s.low), fmtNum(s.high), ' – ')],
                  ['Circuit (L–U)', joinVals(fmtNum(s.lowerCircuit), fmtNum(s.upperCircuit), ' – ')],
                  ['VWAP / Volume', joinVals(fmtNum(s.vwap), fmtCount(s.volume), ' / ')],
                  ['Mkt cap / Turnover', joinVals(fmtCount(s.marketCap), s.turnover == null ? '—' : fmtCompact(s.turnover), ' / ')],
                  ['Price band', s.priceBand ? `${s.priceBand}%` : '—']
                ]
                return (
                  <li key={s.symbol} className={`stock-card ${s.stale ? 'stale' : ''}`}>
                    <div className="stock-card-main">
                      <span className="rank-badge">{pageStart + i + 1}</span>
                      <button className="link-btn stock-card-sym" onClick={() => setSelected(s)}>
                        {s.symbol}
                        {s.aiRecommended && <span className="ai-badge" title="AI recommended pick">{ICONS.ai}</span>}
                      </button>
                      <div className="stock-card-price">
                        <strong>₹{fmtNum(s.ltp)}</strong>
                        <span className={up ? 'pos' : 'neg'}>{up ? '+' : ''}{fmtNum(s.percentChange)}%</span>
                      </div>
                    </div>

                    <div className="stock-card-grid">
                      {cells.map(([label, value]) => (
                        <div key={label} className="stock-card-cell">
                          <span>{label}</span>
                          <strong>{value}</strong>
                        </div>
                      ))}
                    </div>

                    <div className="stock-card-foot">
                      Created {fmtTime(s.createdAt)} · Updated {fmtTime(s.modifiedAt)}
                    </div>
                  </li>
                )
              })}
            </ul>

            <div className="trending-table-wrap">
              <table className="trending-table trending-main">
                <thead>
                  <tr>
                    <th>#</th>
                    <th className="ta-left sortable" onClick={() => onSort('symbol')}>Symbol{sortIcon('symbol')}</th>
                    <th className="sortable" title="Last Traded Price / % change from prev close" onClick={() => onSort('ltp')}>LTP / Change{sortIcon('ltp')}</th>
                    <th className="sortable" onClick={() => onSort('open')}>Open / Prev{sortIcon('open')}</th>
                    <th className="ta-left" title="Intraday low to high; marker is the LTP">Day range</th>
                    <th className="col-circuit" title="Upper / lower circuit">Circuit</th>
                    <th className="sortable" title="Volume-weighted average price (session)" onClick={() => onSort('vwap')}>VWAP{sortIcon('vwap')}</th>
                    <th className="sortable" title="Shares traded" onClick={() => onSort('volume')}>Volume{sortIcon('volume')}</th>
                    <th className="sortable" title="Total market capitalisation (₹)" onClick={() => onSort('marketCap')}>Market cap{sortIcon('marketCap')}</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedStocks.map((s, i) => {
                    const up = (s.percentChange ?? 0) >= 0
                    const hasCircuit = s.upperCircuit != null || s.lowerCircuit != null
                    return (
                      <tr
                        key={s.symbol}
                        className={`clickable ${s.stale ? 'stale' : ''}`}
                        onClick={() => setSelected(s)}
                        title="View details and % change history"
                      >
                        <td className="muted">{pageStart + i + 1}</td>
                        <td className="ta-left sym">
                          {s.symbol}
                          {s.aiRecommended && (
                            <span
                              className="ai-badge"
                              title={`AI recommended pick${s.aiRecommendedAt ? ` at ${fmtTime(s.aiRecommendedAt)}` : ''}`}
                            >
                              {ICONS.ai}
                            </span>
                          )}
                          {s.stale && <span className="stale-badge" title="Not in the latest refresh">∅</span>}
                        </td>
                        <td>
                          <div className="stack">
                            <strong>₹{fmtNum(s.ltp)}</strong>
                            <span className={up ? 'pos' : 'neg'}>{up ? '+' : ''}{fmtNum(s.percentChange)}%</span>
                          </div>
                        </td>
                        <td>
                          <div className="stack">
                            <span>{fmtNum(s.open)}</span>
                            <span className="muted">{fmtNum(s.prevClose)}</span>
                          </div>
                        </td>
                        <td className="range-cell">
                          <RangeBar
                            low={s.low}
                            high={s.high}
                            value={s.ltp}
                            lowLabel={fmtNum(s.low)}
                            highLabel={fmtNum(s.high)}
                          />
                        </td>
                        <td className="col-circuit" title={s.priceBand ? `Price band: ${s.priceBand}%` : 'Circuit limits'}>
                          {hasCircuit ? (
                            <div className="stack stack-left">
                              <span className="pos">U {fmtNum(s.upperCircuit)}</span>
                              <span className="neg">L {fmtNum(s.lowerCircuit)}</span>
                            </div>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td title={s.vwap != null && s.ltp != null ? (s.ltp >= s.vwap ? 'Price above VWAP (bullish)' : 'Price below VWAP (bearish)') : 'Session VWAP'}>
                          <span className={s.vwap == null || s.ltp == null ? 'muted' : s.ltp >= s.vwap ? 'pos' : 'neg'}>
                            {fmtNum(s.vwap)}
                          </span>
                        </td>
                        <td>{fmtCount(s.volume)}</td>
                        <td>{fmtCount(s.marketCap)}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            {!!shownStocks.length && (
              <Pagination
                page={currentPage}
                pageSize={PAGE_SIZE}
                total={shownStocks.length}
                onPage={setPage}
                noun="stocks"
              />
            )}
          </Panel>
        )
      )}

      <TrendingHistoryModal stock={selected} onClose={() => setSelected(null)} />

      {(bestPick || analyzeError) && (
        <Modal
          title={`AI Best Trending Pick · ${type === 'losers' ? 'Losers' : 'Gainers'}`}
          onClose={resetBest}
        >
          {analyzeError && <p className="error">{analyzeError}</p>}
          {analyzing && !bestPick?.summary && (
            <p className="info">{ICONS.ai} Ranking trending stocks in real time…</p>
          )}
          {bestPick && (
            <div className="summary markdown">
              <ReactMarkdown remarkPlugins={[remarkGfm]} components={MD_COMPONENTS}>{bestPick.summary}</ReactMarkdown>
              {analyzing && <span className="cursor">▍</span>}
              {!analyzing && (
                <p className="disclaimer"><em>Disclaimer: Automated analysis, not investment advice.</em></p>
              )}
            </div>
          )}
        </Modal>
      )}
    </section>
  )
}
