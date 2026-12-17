// Helpers shared by every strategy. Strategies stay independent: nothing here
// ranks or scores stocks, it only describes what the broker can trade at all.

// A stock any strategy may buy: seen in the latest refresh (not stale) and a
// regular EQ-series stock with an ISIN. Other series (BE, BZ, SM and so on) are
// trade-for-trade or restricted, so intraday (MIS) orders on them get rejected
// or leave a bad position. It must also have room to reach its target price
// below the upper circuit.
export const isTradable = (s, targetPercent) =>
  !s.stale && !!s.isin && s.series === 'EQ' && hasRoomToTarget(s, targetPercent)

// Fallback target distance, only used when the caller passes none. Callers pass
// the target percent from the trade settings (cfg.targetPercent).
const DEFAULT_TARGET_PERCENT = 3

const isNum = (v) => typeof v === 'number' && Number.isFinite(v)

// True when the target price (price + targetPercent) can still be reached
// under the upper circuit. A stock at or near its upper circuit has no room, so
// the target could never fill. Unknown price or circuit is not blocked.
export function hasRoomToTarget(s, targetPercent) {
  const pct = isNum(targetPercent) && targetPercent > 0 ? targetPercent : DEFAULT_TARGET_PERCENT
  const hist = Array.isArray(s.history) ? s.history : []
  const ltp = isNum(s.ltp) ? s.ltp : hist[hist.length - 1]?.ltp
  if (!isNum(ltp) || !isNum(s.upperCircuit) || s.upperCircuit <= 0) return true
  return ltp * (1 + pct / 100) <= s.upperCircuit + 1e-9
}
