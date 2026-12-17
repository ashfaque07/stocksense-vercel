// Auto trading dashboard: status, stats, setup, manual controls and trade log.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { fetchTrades, runTradeCycle } from '../services/tradeApi.js'
import { isMockEnabled } from '../mocks/flag.js'
import { buildDummyTradesPayload } from '../mocks/dummyTrades.js'
import { STRATEGIES, STRATEGY_BY_ID, STRATEGY_FILTERS, strategyOf } from '../strategies/index.js'
import SegmentedControl from './common/SegmentedControl.jsx'

const KEY_STORAGE = 'tradeAdminKey'
const fmt = (v) => (v === null || v === undefined ? '-' : Number(v).toFixed(2))
const rupee = (v) => (v === null || v === undefined ? '-' : `₹${fmt(v)}`)
const signed = (v) => `${Number(v) >= 0 ? '+' : '-'}₹${fmt(Math.abs(Number(v)))}`
const fmtTime = (v) =>
  v ? new Date(v).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false }) : '-'
const todayIst = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10)

// Dummy data for previewing the layout: open the page with ?demo (or ?mock=1) in the URL.
const DEMO = buildDummyTradesPayload()
const DEMO_MODE = typeof window !== 'undefined' && (new URLSearchParams(window.location.search).has('demo') || isMockEnabled())

const FILTERS = [
  ['all', 'All'],
  ['open', 'Open'],
  ['closed', 'Closed']
]

function StatusBadge({ trade }) {
  const cls = trade.status.toLowerCase()
  const suffix = { STOP_LOSS: 'SL', SQUAREOFF: 'SQ', TARGET: 'TGT' }[trade.exit_reason]
  const label = trade.status === 'CLOSED' && suffix ? `CLOSED-${suffix}` : trade.status
  return (
    <span className="at-status">
      <span className={`at-badge at-badge-${cls}`}>{label}</span>
    </span>
  )
}

// Strategy 1 signals have a screener stage; stage-less strategies (Strategy 2) show their score.
function StageBadge({ signal }) {
  if (signal?.stage) return <span className={`at-stage at-stage-${signal.stage}`}>{signal.stage}</span>
  // Strategy 4's score is a turnover/market-cap ratio, so show that tag instead of a bare number.
  const ratioTag = signal?.tags?.find((t) => t.startsWith('Turnover/MCap'))
  if (ratioTag) {
    const pct = parseFloat(ratioTag.split(' ').pop())
    return (
      <span className="at-stage" title={ratioTag}>
        TO/MC {Number.isFinite(pct) ? pct.toFixed(1) : '-'}%
      </span>
    )
  }
  if (signal?.score != null) return <span className="at-stage">Score {signal.score}</span>
  return null
}

function Stat({ label, value, sub, tone }) {
  return (
    <div className="at-stat">
      <span className="at-stat-label">{label}</span>
      <strong className={`at-stat-value ${tone || ''}`}>{value}</strong>
      <span className="at-stat-sub">{sub}</span>
    </div>
  )
}

export default function AutoTrading() {
  // The admin key is entered and verified on the Settings page; this page only reads it.
  const adminKey = sessionStorage.getItem(KEY_STORAGE) || ''
  const [data, setData] = useState(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [lastCycle, setLastCycle] = useState('')
  const [filter, setFilter] = useState('all')
  const [date, setDate] = useState(todayIst)
  const [strategy, setStrategy] = useState('all')

  const load = useCallback(async () => {
    if (DEMO_MODE) {
      setData(DEMO)
      return
    }
    if (!adminKey) return
    setError('')
    try {
      setData(await fetchTrades(adminKey))
    } catch (err) {
      setError(err.message)
    }
  }, [adminKey])

  useEffect(() => {
    load()
  }, [load])

  const act = async (fn, okText) => {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const out = await fn()
      setMessage(okText(out))
      await load()
      return out
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const run = () =>
    act(
      () => runTradeCycle(adminKey),
      (o) => (o.skipped ? `Skipped: ${o.skipped}` : `${o.mode} mode, ${o.results.length} action(s) taken`)
    ).then((o) => {
      if (o) setLastCycle(o.skipped ? `Skipped: ${o.skipped}` : `${o.mode} mode, ${o.results.length} action(s) taken`)
    })

  const trades = data?.trades || []
  const dates = useMemo(() => [...new Set([todayIst(), ...trades.map((t) => t.trade_date)])], [trades])
  const counts = useMemo(() => {
    const inDate = trades.filter(
      (t) => (date === 'all' || t.trade_date === date) && (strategy === 'all' || strategyOf(t) === strategy)
    )
    return {
      all: inDate.length,
      open: inDate.filter((t) => t.status === 'OPEN').length,
      closed: inDate.filter((t) => t.status === 'CLOSED').length
    }
  }, [trades, date, strategy])

  // Per-strategy results (respects the date filter) for the comparison cards.
  const strategyStats = useMemo(() => {
    const inDate = trades.filter((t) => date === 'all' || t.trade_date === date)
    const rows = STRATEGIES.map((st) => {
      const mine = inDate.filter((t) => strategyOf(t) === st.id)
      const closed = mine.filter((t) => t.status === 'CLOSED' && t.pnl != null)
      const pnl = closed.reduce((sum, t) => sum + Number(t.pnl), 0)
      const wins = closed.filter((t) => Number(t.pnl) > 0).length
      return {
        ...st,
        total: mine.length,
        open: mine.filter((t) => t.status === 'OPEN').length,
        closed: closed.length,
        pnl,
        avg: closed.length ? pnl / closed.length : 0,
        winRate: closed.length ? (wins / closed.length) * 100 : 0
      }
    })
    const best = rows.filter((r) => r.closed).reduce((a, b) => (!a || b.pnl > a.pnl ? b : a), null)
    return rows.map((r) => ({ ...r, isBest: !!best && r.id === best.id }))
  }, [trades, date])
  const visible = trades.filter(
    (t) =>
      (date === 'all' || t.trade_date === date) &&
      (strategy === 'all' || strategyOf(t) === strategy) &&
      (filter === 'all' || t.status === filter.toUpperCase())
  )

  // Summary figures follow the strategy filter, so one strategy's numbers are never
  // mixed with another's.
  const scoped = strategy === 'all' ? trades : trades.filter((t) => strategyOf(t) === strategy)
  const scopeLabel = strategy === 'all' ? 'All strategies' : STRATEGY_BY_ID[strategy]?.name
  const today = todayIst()
  const todayTrades = scoped.filter((t) => t.trade_date === today && ['PENDING', 'OPEN', 'CLOSED'].includes(t.status))
  const openCount = scoped.filter((t) => t.status === 'OPEN').length
  const totalPnl = scoped
    .filter((t) => t.status === 'CLOSED' && (date === 'all' || t.trade_date === date))
    .reduce((sum, t) => sum + Number(t.pnl || 0), 0)
  const todayPnl = scoped
    .filter((t) => t.trade_date === today && t.status === 'CLOSED')
    .reduce((sum, t) => sum + Number(t.pnl || 0), 0)
  const unrealizedPnl = scoped
    .filter((t) => t.status === 'OPEN')
    .reduce((sum, t) => sum + Number(t.unrealized_pnl || 0), 0)
  const cfg = data?.config
  const modeLabel = data ? data.mode[0].toUpperCase() + data.mode.slice(1) : '-'

  return (
    <section className="at">
      <header className="at-head">
        <div className="at-chips">
          <span className={`at-chip ${data?.mode === 'live' ? 'live' : ''}`}>{modeLabel} mode</span>
          <span className={`at-chip ${data?.enabled ? 'on' : ''}`}>
            <i className="at-dot" /> Scheduler {data ? (data.enabled ? 'on' : 'off') : '-'}
          </span>
        </div>
        <div className="at-actions">
          <button className="at-btn" onClick={load} disabled={busy || !adminKey}>
            Reload trades
          </button>
          <button className="at-btn at-btn-primary" onClick={run} disabled={busy || !adminKey}>
            Scan & trade now
          </button>
        </div>
      </header>

      {error && <p className="error">{error}</p>}
      {!adminKey && !DEMO_MODE && (
        <p className="info">Enter and verify the admin key in Settings to load trades.</p>
      )}

      <div className="at-stats">
        <Stat
          label="Total P&L"
          value={data ? signed(totalPnl) : '-'}
          sub={`Closed trades · ${scopeLabel}${date === 'all' ? '' : ` · ${date}`}`}
          tone={data ? (totalPnl >= 0 ? 'pos' : 'neg') : ''}
        />
        <Stat label="Open positions" value={openCount} sub={scopeLabel} />
        <Stat
          label="Trades today"
          value={!cfg ? '-' : strategy === 'all' ? String(todayTrades.length) : `${todayTrades.length} / ${cfg.maxPositions}`}
          sub={
            !cfg
              ? ''
              : strategy === 'all'
                ? `Limit ${cfg.maxPositions} per strategy`
                : todayTrades.length >= cfg.maxPositions
                  ? 'Daily limit reached'
                  : 'Daily limit'
          }
        />
        <Stat
          label="Capital per trade"
          value={cfg ? rupee(cfg.capitalPerTrade).replace('.00', '') : '-'}
          sub={data?.mode === 'live' ? 'Live funds' : 'Paper funds'}
        />
      </div>
      {data && (
        <p className="at-today">
          Realized today:{' '}
          <strong className={todayPnl >= 0 ? 'pos' : 'neg'}>{signed(todayPnl)}</strong>
          {' · '}Unrealized:{' '}
          <strong className={unrealizedPnl >= 0 ? 'pos' : 'neg'}>{signed(unrealizedPnl)}</strong>
        </p>
      )}

      <div className="at-card">
        <h3>Trading setup</h3>
        <div className="at-setup">
          <div className="at-field">
            <label>Mode</label>
            <div className="at-readonly">{modeLabel}</div>
          </div>
          <div className="at-field">
            <label>Stop loss</label>
            <div className="at-readonly">{cfg ? `${cfg.stopLossPercent}%` : '-'}</div>
          </div>
          <div className="at-field">
            <label>Target</label>
            <div className="at-readonly">{cfg ? `${cfg.targetPercent}%` : '-'}</div>
          </div>
          <div className="at-field">
            <label>Max trades / day</label>
            <div className="at-readonly">{cfg ? cfg.maxPositions : '-'}</div>
          </div>
        </div>
        <p className="at-strat-rule">Admin key and each strategy's Off / Paper / Live are set in Settings.</p>
      </div>

      {(lastCycle || message) && (
        <div className="at-banner">
          <strong>Last cycle</strong>
          <span>{lastCycle || message}</span>
        </div>
      )}

      <div className="at-card">
        <div className="at-strat-head">
          <h3>Strategy comparison</h3>
          <span className="at-strat-note">
            {DEMO_MODE ? 'Demo data for testing' : 'Each strategy picks and trades on its own'}
            {date !== 'all' ? ` · ${date}` : ''}
          </span>
        </div>
        <div className="at-strats">
          {strategyStats.map((s) => (
            <article
              key={s.id}
              className={`at-strat ${s.isBest ? 'best' : ''} ${strategy === s.id ? 'selected' : ''}`}
            >
              <div className="at-strat-top">
                <div className="at-strat-name">
                  <span className="at-strat-title">
                    <b>{s.name}</b>
                    {s.rules.length > 0 && (
                      <span className="at-tip">
                        <button
                          type="button"
                          className="at-tip-btn"
                          aria-label={`${s.name} rules`}
                          aria-describedby={`strat-rules-${s.id}`}
                        >
                          i
                        </button>
                        <ul id={`strat-rules-${s.id}`} role="tooltip" className="at-strat-rules">
                          {s.rules.map((r) => {
                            const text = r
                              .replace('{sl}', cfg?.stopLossPercent ?? s.stopLossPercent)
                              .replace('{target}', cfg?.targetPercent ?? s.targetPercent)
                            return <li key={r}>{text}</li>
                          })}
                        </ul>
                      </span>
                    )}
                  </span>
                  <small>{s.tagline}</small>
                </div>
                {s.isBest && <span className="at-strat-badge">Best so far</span>}
              </div>
              <strong className={`at-strat-pnl ${s.closed ? (s.pnl >= 0 ? 'pos' : 'neg') : ''}`}>
                {s.closed ? signed(s.pnl) : '—'}
              </strong>
              <dl className="at-strat-grid">
                <div>
                  <dt>Trades</dt>
                  <dd>{s.total}</dd>
                </div>
                <div>
                  <dt>Win rate</dt>
                  <dd>{s.closed ? `${s.winRate.toFixed(0)}%` : '—'}</dd>
                </div>
                <div>
                  <dt>Avg P&amp;L</dt>
                  <dd>{s.closed ? signed(s.avg) : '—'}</dd>
                </div>
                <div>
                  <dt>Open</dt>
                  <dd>{s.open}</dd>
                </div>
              </dl>
              {s.pending ? (
                <p className="at-strat-pending">Rules pending. Does not trade yet.</p>
              ) : (
                <p className="at-strat-rule">
                  SL {cfg?.stopLossPercent ?? s.stopLossPercent}% · Target {cfg?.targetPercent ?? s.targetPercent}% · {(data?.strategyModes?.[s.id] || 'paper').replace(/^./, (c) => c.toUpperCase())}
                </p>
              )}
            </article>
          ))}
        </div>
      </div>

      <div className="at-card">
        <div className="at-trades-head">
          <h3>Trades</h3>
          <SegmentedControl
            id="trade-strategy"
            label="Strategy"
            options={STRATEGY_FILTERS}
            value={strategy}
            onChange={setStrategy}
          />
          <div className="at-tabs" role="tablist">
            {FILTERS.map(([key, label]) => (
              <button
                key={key}
                role="tab"
                aria-selected={filter === key}
                className={filter === key ? 'active' : ''}
                onClick={() => setFilter(key)}
              >
                {label} <span>{counts[key]}</span>
              </button>
            ))}
          </div>
          <select id="trade-date" aria-label="Trade date" className="at-input at-date" value={date} onChange={(e) => setDate(e.target.value)}>
            <option value="all">All dates</option>
            {dates.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </div>

        {/* Desktop: table */}
        <div className="at-table-wrap">
          <table className="at-table">
            <thead>
              <tr>
                {['Symbol', 'Strategy', 'Status', 'Qty', 'Entry', 'Stop loss', 'Target', 'Exit', 'P&L', 'Time in', 'Time out', 'Signal'].map(
                  (h) => (
                    <th key={h}>{h}</th>
                  )
                )}
              </tr>
            </thead>
            <tbody>
              {visible.map((t) => (
                <tr key={t.id} title={t.error || ''}>
                  <td className="at-sym">
                    <b>{t.symbol}</b>
                    <small>{t.mode === 'live' ? 'Live trade' : 'Paper trade'}</small>
                  </td>
                  <td>
                    {STRATEGY_BY_ID[strategyOf(t)] ? (
                      <span className="at-strat-tag">{STRATEGY_BY_ID[strategyOf(t)].name}</span>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td>
                    <StatusBadge trade={t} />
                  </td>
                  <td>{t.qty}</td>
                  <td>{rupee(t.entry_price)}</td>
                  <td>{rupee(t.sl_price)}</td>
                  <td>{rupee(t.target_price)}</td>
                  <td>{t.exit_price == null ? '—' : rupee(t.exit_price)}</td>
                  <td className={t.pnl == null ? '' : Number(t.pnl) >= 0 ? 'pos' : 'neg'}>
                    {t.pnl == null ? '—' : signed(t.pnl)}
                  </td>
                  <td>{fmtTime(t.entry_time)}</td>
                  <td>{t.exit_time ? fmtTime(t.exit_time) : '—'}</td>
                  <td>
                    <StageBadge signal={t.signal} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Mobile: cards */}
        <div className="at-cards">
          {visible.map((t) => (
            <article className="at-trade" key={t.id} title={t.error || ''}>
              <div className="at-trade-head">
                <div className="at-sym">
                  <b>{t.symbol}</b>
                  <small>{t.mode === 'live' ? 'Live trade' : 'Paper trade'}</small>
                </div>
                <StatusBadge trade={t} />
                {STRATEGY_BY_ID[strategyOf(t)] && (
                  <span className="at-strat-tag">{STRATEGY_BY_ID[strategyOf(t)].name}</span>
                )}
              </div>
              <div className="at-trade-head-row">
                {t.pnl != null && (
                  <strong className={`at-trade-pnl ${Number(t.pnl) >= 0 ? 'pos' : 'neg'}`}>{signed(t.pnl)}</strong>
                )}
                <StageBadge signal={t.signal} />
              </div>
              <dl className="at-trade-grid">
                <div>
                  <dt>Qty</dt>
                  <dd>{t.qty}</dd>
                </div>
                <div>
                  <dt>Entry</dt>
                  <dd>{rupee(t.entry_price)}</dd>
                </div>
                <div>
                  <dt>{t.status === 'CLOSED' ? 'Exit' : 'Target'}</dt>
                  <dd>{rupee(t.status === 'CLOSED' ? t.exit_price : t.target_price)}</dd>
                </div>
                <div>
                  <dt>Stop loss</dt>
                  <dd>{rupee(t.sl_price)}</dd>
                </div>
                <div>
                  <dt>In</dt>
                  <dd>{fmtTime(t.entry_time)}</dd>
                </div>
                <div>
                  <dt>Out</dt>
                  <dd>{t.exit_time ? fmtTime(t.exit_time) : '—'}</dd>
                </div>
              </dl>
            </article>
          ))}
        </div>

        {data && !visible.length && <p className="info">No trades yet.</p>}
        {data && (
          <p className="at-foot">
            Showing {visible.length} trade{visible.length === 1 ? '' : 's'}
          </p>
        )}
      </div>

      {data?.mode !== 'live' && (
        <div className="at-note">Paper mode is enabled. No real orders will be placed.</div>
      )}
    </section>
  )
}
