// Strategy 1: AI-picked gainers that the Intraday screener rates IMMINENT or COILING.
//
// This is the original auto-trading rule set. Its pick logic lives here, in
// pick(), and runs independently of the other strategies.

import { analyzeStore, mergeData } from '../utils/intradayScreener.js'
import { isTradable } from './common.js'

const TURNOVER_UNIT = 1e5 // trending turnover is in rupees lakh
const SCORE_THRESHOLD = 60 // watch-list threshold handed to the screener; it ranks, it does not filter
const DEFAULT_BUY_STAGES = ['IMMINENT', 'COILING']

export const strategy = {
  id: 'strategy1',
  name: 'Strategy 1',
  tagline: 'AI pick + screener stage',
  stopLossPercent: 5,
  targetPercent: 3,
  pending: false,
  liveCapable: true,
  description: 'AI-picked gainers that the intraday screener rates IMMINENT or COILING.',
  rules: [
    'AI-recommended gainer, regular EQ series',
    'Screener stage IMMINENT or COILING',
    'Skips stocks that touched the upper circuit',
    'Entries 09:30 to 15:15 IST, max 3 trades a day',
    'Exit on {sl}% stop loss, {target}% target or 15:15 square-off'
  ],
  pick
}

// stocks: today's gainers snapshot. ctx: { day, buyStages, targetPercent }.
// Returns [{ stock, stage, score, tags }], best score first.
export function pick(stocks, { day, buyStages = DEFAULT_BUY_STAGES, targetPercent } = {}) {
  const candidates = stocks
    .filter((s) => isTradable(s, targetPercent) && s.aiRecommended)
    .map((s) => ({ ...s, date: day }))
  if (!candidates.length) return []

  return analyzeStore(mergeData({}, candidates).store, SCORE_THRESHOLD, TURNOVER_UNIT)
    // Skip anything that has hit its upper circuit today (r.uc is set if any
    // snapshot reached the limit): it can't be bought reliably and tends to fade.
    .filter((r) => !r.uc && buyStages.includes(r.stage))
    .sort((a, b) => b.score - a.score)
    .map((r) => ({ stock: r.s, stage: r.stage, score: r.score, tags: r.tags.map((t) => t[1]) }))
}
