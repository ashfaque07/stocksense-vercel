// Strategy 3: three-factor, 100-point score.
//
// Every tradable gainer is scored out of 100 on three factors, and the highest
// scores at or above MIN_SCORE are bought:
//   VWAP strength 40, trading volume 35, opening gap 25.
// It needs no AI pick, no screener stage and no price history. All three factors
// come from the latest snapshot, so it works from the first refresh of the day.
// It picks independently of Strategies 1 and 2.
//
// score(stock) is a pure function with no dependencies, so it runs in the
// browser or on the server. Pass a trending stock as stored in the snapshot:
// ltp, vwap, volume (cumulative shares traded), open and prevClose. If ltp or
// vwap are missing it falls back to the latest history entry. Missing data
// scores 0 for that factor.
//
// Band edges follow the scoring table:
//   VWAP strength and opening gap: "A-B" means > A and <= B. Exactly at VWAP counts
//     as the 0-1% band; only a price below VWAP scores 0.
//   Trading volume: "A-B" means A <= shares < B (1 lakh = 100,000; 1 crore = 10,000,000).

import { isTradable } from './common.js'

export const MAX_SCORE = 100
// Entry cutoff. Not specified, so this is a choice you can tune. At 70 a stock
// below VWAP can never qualify: it scores 0 for VWAP strength, so its best
// possible total is 35 + 25 = 60.
export const MIN_SCORE = 70

export const strategy = {
  id: 'strategy3',
  name: 'Strategy 3',
  tagline: 'Momentum Edge 3',
  // Display only: Strategy 3 uses the same exits, limits and capital as Strategy 1.
  stopLossPercent: 5,
  targetPercent: 3,
  pending: false,
  liveCapable: true,
  description: 'Focused 3-factor strategy using VWAP, volume, and opening gap',
  rules: [
    'Scores every tradable gainer out of 100 on 3 factors',
    'VWAP strength 40: best when 2-4% above VWAP, 0 below it',
    'Trading volume 35: cumulative shares, best from 50 lakh up',
    'Opening gap 25: best when the gap is 0-2%, falls as it grows',
    `Buys the highest scores, ${MIN_SCORE} or above`,
    'No AI pick or screener stage needed.',
    'Exit on {sl}% stop loss, {target}% target or 15:15 square-off'
  ],
  pick
}

const LAKH = 1e5
const CRORE = 1e7

const isNum = (v) => typeof v === 'number' && Number.isFinite(v)

// First band whose upper limit is >= value (upper edge inclusive).
const bandLe = (value, bands) => {
  for (const [max, pts] of bands) if (value <= max) return pts
  return 0
}
// First band whose upper limit is > value (upper edge exclusive).
const bandLt = (value, bands) => {
  for (const [max, pts] of bands) if (value < max) return pts
  return 0
}

const fmtShares = (v) => {
  if (v >= CRORE) return `${(v / CRORE).toFixed(2)} Cr shares`
  if (v >= LAKH) return `${(v / LAKH).toFixed(2)} L shares`
  return `${Math.round(v).toLocaleString('en-IN')} shares`
}

// Returns { score, max, factors: [{ key, label, weight, points, detail }] }.
export function score(stock) {
  const hist = Array.isArray(stock.history) ? stock.history : []
  const last = hist[hist.length - 1] || {}
  const ltp = isNum(stock.ltp) ? stock.ltp : last.ltp
  const vwap = isNum(stock.vwap) ? stock.vwap : last.vwap

  const factors = []
  const add = (key, label, weight, points, detail) => factors.push({ key, label, weight, points, detail })

  // 1. VWAP strength (40): (LTP - VWAP) / VWAP x 100
  if (!isNum(ltp) || !isNum(vwap) || vwap <= 0) add('vwap', 'VWAP strength', 40, 0, 'no VWAP')
  else {
    const prem = ((ltp - vwap) / vwap) * 100
    const pts = prem < 0 ? 0 : bandLe(prem, [[1, 15], [2, 25], [4, 40], [6, 35], [10, 20], [Infinity, 10]])
    add('vwap', 'VWAP strength', 40, pts, prem < 0 ? `${Math.abs(prem).toFixed(2)}% below VWAP` : `${prem.toFixed(2)}% above VWAP`)
  }

  // 2. Trading volume (35): cumulative shares traded by scan time
  if (!isNum(stock.volume) || stock.volume < 0) add('volume', 'Trading volume', 35, 0, 'no volume')
  else {
    const pts = bandLt(stock.volume, [[1 * LAKH, 0], [5 * LAKH, 10], [10 * LAKH, 20], [50 * LAKH, 30], [Infinity, 35]])
    add('volume', 'Trading volume', 35, pts, fmtShares(stock.volume))
  }

  // 3. Opening gap (25): (Open - Previous Close) / Previous Close x 100
  if (!isNum(stock.open) || !isNum(stock.prevClose) || stock.prevClose <= 0) add('gap', 'Opening gap', 25, 0, 'no data')
  else {
    const gap = ((stock.open - stock.prevClose) / stock.prevClose) * 100
    const pts = gap < 0 ? 5 : bandLe(gap, [[2, 25], [4, 22], [6, 18], [8, 15], [10, 12], [15, 8], [Infinity, 3]])
    add('gap', 'Opening gap', 25, pts, `${gap.toFixed(2)}% gap`)
  }

  const total = factors.reduce((sum, f) => sum + f.points, 0)
  return { score: total, max: MAX_SCORE, factors }
}

// stocks: today's gainers snapshot.
// Returns [{ stock, stage, score, tags }], best score first. This strategy has
// no stage, so stage is null.
export function pick(stocks, { targetPercent } = {}) {
  return stocks
    .filter((s) => isTradable(s, targetPercent))
    .map((stock) => ({ stock, result: score(stock) }))
    .filter((r) => r.result.score >= MIN_SCORE)
    .sort((a, b) => b.result.score - a.result.score)
    .map((r) => ({
      stock: r.stock,
      stage: null,
      score: r.result.score,
      tags: r.result.factors.filter((f) => f.points > 0).map((f) => `${f.label} +${f.points}`)
    }))
}
