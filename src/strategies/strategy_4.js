// Strategy 4: gap-up + heavy-turnover breakout, qualified before 1 PM IST.
//
// A tradable stock is picked when all of these hold:
//   1. Its first history snapshot already shows a change of 5% or more.
//   2. Market cap is between 500 and 4000 crore.
//   3. At some snapshot in its history, taken before 13:00 IST, its change was
//      10% or more while turnover / market cap was above 1%.
// It needs no AI pick or screener stage and picks independently of the others.
//
// Units: marketCap is in rupees, history[].turnover is in rupees lakh.

import { isTradable } from './common.js'

export const MIN_OPEN_CHANGE_PERCENT = 5
export const MIN_MARKET_CAP_CR = 500
export const MAX_MARKET_CAP_CR = 4000
export const MIN_CHANGE_PERCENT = 10
export const MIN_TURNOVER_MCAP_PERCENT = 1
const CUTOFF_MINUTES_IST = 13 * 60

const CRORE = 1e7
const LAKH = 1e5
const IST_OFFSET_MIN = 330

export const strategy = {
  id: 'strategy4',
  name: 'Strategy 4',
  tagline: 'Gap-up Turnover Breakout',
  stopLossPercent: 5,
  targetPercent: 3,
  pending: false,
  liveCapable: true,
  description: 'Gap-up small caps with 10%+ change on heavy turnover before 1 PM',
  rules: [
    `Up ${MIN_OPEN_CHANGE_PERCENT}% or more at its first history snapshot`,
    `Market cap ${MIN_MARKET_CAP_CR} to ${MAX_MARKET_CAP_CR} Cr`,
    `Change ${MIN_CHANGE_PERCENT}% or more with turnover/market cap above ${MIN_TURNOVER_MCAP_PERCENT}%`,
    'The change and turnover condition must be met before 13:00 IST (checked in history)',
    'Exit on {sl}% stop loss, {target}% target or 15:15 square-off'
  ],
  pick
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v)

const minutesIst = (time) => {
  const t = new Date(time).getTime()
  if (!Number.isFinite(t)) return null
  const d = new Date(t + IST_OFFSET_MIN * 60000)
  return d.getUTCHours() * 60 + d.getUTCMinutes()
}

// Returns { ok, gap, capCr, hit } where hit is the first qualifying snapshot.
// gap is the change at the first history snapshot (the stock's "open").
export function evaluate(stock) {
  const history = Array.isArray(stock.history) ? stock.history : []
  if (!history.length) return { ok: false }
  const gap = history[0].percentChange
  if (!isNum(gap) || gap < MIN_OPEN_CHANGE_PERCENT) return { ok: false }

  if (!isNum(stock.marketCap) || stock.marketCap <= 0) return { ok: false }
  const capCr = stock.marketCap / CRORE
  if (capCr < MIN_MARKET_CAP_CR || capCr > MAX_MARKET_CAP_CR) return { ok: false }

  for (const h of history) {
    const m = minutesIst(h.time)
    if (m === null || m >= CUTOFF_MINUTES_IST) continue
    if (!isNum(h.percentChange) || h.percentChange < MIN_CHANGE_PERCENT) continue
    if (!isNum(h.turnover)) continue
    const ratio = ((h.turnover * LAKH) / stock.marketCap) * 100
    if (ratio > MIN_TURNOVER_MCAP_PERCENT) return { ok: true, gap, capCr, hit: { h, ratio } }
  }
  return { ok: false }
}

// Returns [{ stock, stage, score, tags }], highest TO/MC ratio first.
export function pick(stocks, { targetPercent } = {}) {
  return stocks
    .filter((s) => isTradable(s, targetPercent))
    .map((stock) => ({ stock, r: evaluate(stock) }))
    .filter((x) => x.r.ok)
    .sort((a, b) => b.r.hit.ratio - a.r.hit.ratio)
    .map(({ stock, r }) => ({
      stock,
      stage: null,
      score: Math.round(r.hit.ratio * 100) / 100,
      tags: [
        `Open ${r.gap.toFixed(1)}%`,
        `MCap ${Math.round(r.capCr).toLocaleString('en-IN')} Cr`,
        `Change ${r.hit.h.percentChange.toFixed(1)}%`,
        `Turnover/MCap ${r.hit.ratio.toFixed(2)}%`
      ]
    }))
}
