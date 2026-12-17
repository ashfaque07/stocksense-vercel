// Strategy 2: 100-point, nine-factor stock score.
//
// Every tradable gainer is scored out of 100 and the highest scores at or above
// MIN_SCORE are bought. It does not need an AI pick (the AI factor is worth 5
// points) and it does not use the Intraday screener stages, so it picks
// independently of Strategy 1.
//
// score(stock) is a pure function with no dependencies, so it runs in the
// browser or on the server. Pass a trending stock as stored in the snapshot:
// ltp, open, prevClose, high, vwap, marketCap, upperCircuit, percentChange,
// aiRecommended, aiRecommendedAt and a `history` array of
// { time, percentChange, ltp, vwap, turnover }.
//
// Factors that need history (turnover acceleration, momentum consistency,
// breakout) score 0 until enough snapshots exist, so early in the day the best
// possible score is lower. Missing data also scores 0.
// Band edges: "A-B" means > A and <= B, except where the table says "<"
// (turnover acceleration and market cap use A <= value < B).

import { isTradable } from './common.js'

export const MAX_SCORE = 100
// Entry cutoff. Not specified yet: change this to tune how selective the strategy is.
export const MIN_SCORE = 60

export const strategy = {
  id: 'strategy2',
  name: 'Strategy 2',
  tagline: 'Momentum Pro (9-factor score)',
  // Display only: Strategy 2 uses the same exits, limits and capital as Strategy 1.
  stopLossPercent: 5,
  targetPercent: 3,
  pending: false,
  liveCapable: true,
  description: 'Advanced 9-factor scoring model (100 points).',
  rules: [
    'Scores every tradable gainer out of 100 on 9 factors',
    'Early momentum 20, turnover acceleration 15',
    'VWAP position 15, market cap 15',
    'Opening gap 10, momentum consistency 10',
    'Upper-circuit distance 5, AI pick 5, breakout 5',
    `Buys the highest scores, ${MIN_SCORE} or above`,
    'No AI pick required.',
    'Exit on {sl}% stop loss, {target}% target or 15:15 square-off'
  ],
  pick
}

const CRORE = 1e7
const MIN = 60000
// A change in %-change smaller than this (in percentage points) counts as flat.
const FLAT_PP = 0.1

const isNum = (v) => typeof v === 'number' && Number.isFinite(v)
const time = (h) => new Date(h.time).getTime()

// First band whose upper limit is >= value (inclusive upper edge).
const bandLe = (value, bands) => {
  for (const [max, pts] of bands) if (value <= max) return pts
  return 0
}
// First band whose upper limit is > value (exclusive upper edge).
const bandLt = (value, bands) => {
  for (const [max, pts] of bands) if (value < max) return pts
  return 0
}

// Turnover added per minute over the last 30 min, relative to the 30 min before
// it, as a percentage. null when there is not enough history. Same definition as
// the Intraday screener's "turnover rate" signal.
function turnoverAcceleration(h) {
  const n = h.length
  if (n < 3) return null
  const last = h[n - 1]
  const lastT = time(last)
  const before = (mins) => {
    for (let k = n - 2; k >= 0; k--) if (lastT - time(h[k]) >= mins * MIN) return h[k]
    return null
  }
  const ref30 = before(30)
  if (!ref30) return null
  const ref60 = before(60) || h[0]
  const recentSpan = lastT - time(ref30)
  const priorSpan = time(ref30) - time(ref60)
  if (!(recentSpan > 0) || !(priorSpan > 0)) return null
  const recent = (last.turnover - ref30.turnover) / recentSpan
  const prior = (ref30.turnover - ref60.turnover) / priorSpan
  if (!isNum(recent) || !isNum(prior) || !(prior > 0)) return null
  return (recent / prior - 1) * 100
}

// Direction of the last 3 moves in %-change: counts of rises, flats and falls.
function recentMoves(h) {
  if (h.length < 4) return null
  const p = h.slice(-4).map((x) => x.percentChange)
  if (!p.every(isNum)) return null
  const moves = { rise: 0, flat: 0, fall: 0 }
  for (let i = 1; i < p.length; i++) {
    const d = p[i] - p[i - 1]
    if (d > FLAT_PP) moves.rise++
    else if (d < -FLAT_PP) moves.fall++
    else moves.flat++
  }
  return moves
}

// Intraday pattern from the snapshots we hold: breakout above the earlier
// intraday high, VWAP recovery with momentum, or consolidation near the high.
function pattern(stock, h) {
  const n = h.length
  if (n < 3) return [0, 'not enough history']
  const last = h[n - 1]
  if (!isNum(last.ltp)) return [0, 'no price']

  const prior = h.slice(0, n - 1).map((x) => x.ltp).filter(isNum)
  if (prior.length && last.ltp > Math.max(...prior)) return [5, 'breakout above previous high']

  if (isNum(last.vwap) && last.ltp > last.vwap) {
    const wasBelow = h.slice(0, n - 1).some((x) => isNum(x.vwap) && isNum(x.ltp) && x.ltp < x.vwap)
    if (wasBelow && last.ltp > h[n - 2].ltp) return [4, 'VWAP recovery with momentum']
  }

  const high = Math.max(isNum(stock.high) ? stock.high : 0, ...h.map((x) => x.ltp).filter(isNum))
  const l3 = h.slice(-3).map((x) => x.ltp).filter(isNum)
  if (l3.length === 3) {
    const spread = ((Math.max(...l3) - Math.min(...l3)) / last.ltp) * 100
    if (last.ltp >= high * 0.99 && spread <= 1) return [3, 'consolidation near high']
  }
  return [0, 'no pattern']
}

// Returns { score, max, factors: [{ key, label, weight, points, detail }] }.
export function score(stock, { scanTime = Date.now() } = {}) {
  const hist = Array.isArray(stock.history) && stock.history.length
    ? stock.history
    : [{ time: stock.modifiedAt, percentChange: stock.percentChange, ltp: stock.ltp, vwap: stock.vwap, turnover: stock.turnover }]
  const last = hist[hist.length - 1]
  const pc = isNum(stock.percentChange) ? stock.percentChange : last.percentChange
  const ltp = isNum(stock.ltp) ? stock.ltp : last.ltp
  const vwap = isNum(stock.vwap) ? stock.vwap : last.vwap

  const factors = []
  const add = (key, label, weight, points, detail) => factors.push({ key, label, weight, points, detail })

  // 1. Early price momentum (20)
  if (!isNum(pc)) add('momentum', 'Early price momentum', 20, 0, 'no data')
  else {
    const pts = pc < 0 ? 0 : bandLe(pc, [[2, 2], [4, 5], [6, 10], [8, 15], [12, 20], [15, 16], [Infinity, 10]])
    add('momentum', 'Early price momentum', 20, pts, `${pc.toFixed(2)}% change`)
  }

  // 2. Turnover acceleration (15)
  const acc = turnoverAcceleration(hist)
  if (acc === null) add('turnover', 'Turnover acceleration', 15, 0, 'not enough history')
  else {
    const pts = acc < 0 ? 0 : bandLt(acc, [[20, 2], [50, 5], [100, 9], [200, 12], [Infinity, 15]])
    add('turnover', 'Turnover acceleration', 15, pts, `${acc.toFixed(0)}% vs prior 30m`)
  }

  // 3. VWAP position and strength (15)
  if (!isNum(ltp) || !isNum(vwap) || vwap <= 0) add('vwap', 'VWAP position and strength', 15, 0, 'no VWAP')
  else {
    const prem = ((ltp - vwap) / vwap) * 100
    const pts = prem < 0 ? 0 : bandLe(prem, [[1, 5], [2, 10], [4, 15], [6, 12], [10, 7], [Infinity, 3]])
    add('vwap', 'VWAP position and strength', 15, pts, prem < 0 ? `${Math.abs(prem).toFixed(2)}% below` : `${prem.toFixed(2)}% above`)
  }

  // 4. Market-cap suitability (15)
  if (!isNum(stock.marketCap) || stock.marketCap <= 0) add('marketCap', 'Market-cap suitability', 15, 0, 'no market cap')
  else {
    const cr = stock.marketCap / CRORE
    const pts = bandLt(cr, [[100, 5], [200, 12], [300, 13], [500, 14], [1000, 14], [5000, 15], [10000, 10], [25000, 7], [50000, 4], [Infinity, 2]])
    add('marketCap', 'Market-cap suitability', 15, pts, `${Math.round(cr).toLocaleString('en-IN')} Cr`)
  }

  // 5. Opening gap (10)
  if (!isNum(stock.open) || !isNum(stock.prevClose) || stock.prevClose <= 0) add('gap', 'Opening gap', 10, 0, 'no data')
  else {
    const gap = ((stock.open - stock.prevClose) / stock.prevClose) * 100
    const pts = gap < 0 ? 3 : bandLe(gap, [[2, 10], [4, 9], [6, 8], [8, 6], [10, 5], [15, 3], [Infinity, 1]])
    add('gap', 'Opening gap', 10, pts, `${gap.toFixed(2)}% gap`)
  }

  // 6. Momentum consistency (10)
  const moves = recentMoves(hist)
  if (!moves) add('consistency', 'Momentum consistency', 10, 0, 'not enough history')
  else {
    let pts = 3
    let label = 'sideways'
    if (moves.rise === 3) { pts = 10; label = '3 consecutive rises' }
    else if (moves.rise === 2 && moves.flat === 1) { pts = 8; label = '2 rises + 1 flat' }
    else if (moves.rise === 2 && moves.fall === 1) { pts = 6; label = '2 rises + 1 fall' }
    else if (moves.fall >= 2) { pts = 0; label = 'mostly declining' }
    add('consistency', 'Momentum consistency', 10, pts, label)
  }

  // 7. Distance from upper circuit (5)
  if (!isNum(stock.upperCircuit) || stock.upperCircuit <= 0 || !isNum(ltp)) add('circuit', 'Distance from upper circuit', 5, 0, 'no circuit data')
  else {
    const toUC = ((stock.upperCircuit - ltp) / stock.upperCircuit) * 100
    add('circuit', 'Distance from upper circuit', 5, bandLe(toUC, [[1, 1], [3, 3], [7, 5], [12, 4], [Infinity, 2]]), `${toUC.toFixed(2)}% to upper circuit`)
  }

  // 8. AI recommendation (5): recommended at or before the scan time
  const at = stock.aiRecommendedAt ? new Date(stock.aiRecommendedAt).getTime() : null
  const recommended = !!stock.aiRecommended && (at === null || at <= scanTime)
  add('ai', 'AI recommendation', 5, recommended ? 5 : 0, recommended ? 'recommended before scan' : 'not recommended')

  // 9. Intraday recovery / breakout (5)
  const [patPts, patLabel] = pattern(stock, hist)
  add('pattern', 'Intraday recovery / breakout', 5, patPts, patLabel)

  const total = factors.reduce((sum, f) => sum + f.points, 0)
  return { score: total, max: MAX_SCORE, factors }
}

// stocks: today's gainers snapshot. ctx: { scanTime, targetPercent }.
// Returns [{ stock, stage, score, tags }], best score first. This strategy has
// no stage, so stage is null.
export function pick(stocks, { scanTime = Date.now(), targetPercent } = {}) {
  return stocks
    .filter((s) => isTradable(s, targetPercent))
    .map((stock) => ({ stock, result: score(stock, { scanTime }) }))
    .filter((r) => r.result.score >= MIN_SCORE)
    .sort((a, b) => b.result.score - a.result.score)
    .map((r) => ({
      stock: r.stock,
      stage: null,
      score: r.result.score,
      tags: r.result.factors.filter((f) => f.points > 0).map((f) => `${f.label} +${f.points}`)
    }))
}
