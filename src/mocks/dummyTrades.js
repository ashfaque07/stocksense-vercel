// Deterministic dummy trades for the Auto Trading page (no randomness, so the
// numbers are stable between reloads). Each trade is tagged with a strategy so
// the strategy filter and comparison can be tested without a real backend.

import { STRATEGIES } from '../strategies/index.js'

const SYMBOLS = [
  ['KITEX', 145.32], ['OMAXAUTO', 229.9], ['JINDRILL', 561.35], ['GOYALALUM', 8.28],
  ['DELTACORP', 85.6], ['KELLTONTEC', 12.99], ['INDOBORAX', 386.4], ['PILANIINVS', 1370.5],
  ['CENTENKA', 842.1], ['SHUKRAMED', 118.4]
]

// Two trades per strategy per day, newest day first. W = hit target, L = hit
// stop loss, O = still open (only valid for today).
const OUTCOMES = {
  strategy1: 'OWWWLWWWWL',
  strategy2: 'WOWLWWLWWW',
  strategy3: 'OLLWLWLLWL',
  strategy4: 'WOWWLWLWWL'
}

const CAPITAL_PER_TRADE = 1000
const round2 = (n) => Math.round(n * 100) / 100

export function buildDummyTradesPayload() {
  const ist = Date.now() + 5.5 * 3600e3
  const dayKey = (back) => new Date(ist - back * 86400e3).toISOString().slice(0, 10)
  const at = (day, hm) => new Date(day + 'T' + hm + '+05:30').toISOString()

  const trades = []
  let n = 0
  STRATEGIES.forEach((st, si) => {
    OUTCOMES[st.id].split('').forEach((outcome, i) => {
      const dayBack = Math.floor(i / 2)
      const day = dayKey(dayBack)
      const [symbol, base] = SYMBOLS[(n + si * 3) % SYMBOLS.length]
      const entry = round2(base * (1 + ((n % 4) - 1.5) * 0.004))
      const qty = Math.max(1, Math.floor(CAPITAL_PER_TRADE / entry))
      const sl = round2(entry * (1 - st.stopLossPercent / 100))
      const target = round2(entry * (1 + st.targetPercent / 100))
      const inH = 9 + Math.floor((n * 7) % 3)
      const inM = 31 + ((n * 11) % 25)
      const entryTime = String(inH).padStart(2, '0') + ':' + String(inM).padStart(2, '0') + ':05'
      const outTime = String(inH + 1).padStart(2, '0') + ':' + String((inM + 17) % 60).padStart(2, '0') + ':05'

      const trade = {
        id: 'dummy-' + st.id + '-' + i,
        trade_date: day,
        symbol,
        mode: 'paper',
        strategy: st.id,
        status: 'OPEN',
        qty,
        entry_price: entry,
        sl_price: sl,
        target_price: target,
        exit_price: null,
        exit_reason: null,
        pnl: null,
        entry_time: at(day, entryTime),
        exit_time: null,
        signal:
          st.id === 'strategy1'
            ? { stage: n % 2 ? 'COILING' : 'IMMINENT' }
            : st.id === 'strategy4'
              ? {
                  stage: null,
                  score: round2(1 + ((n * 7) % 10) / 10),
                  tags: [`Turnover/MCap ${round2(1 + ((n * 7) % 10) / 10).toFixed(2)}%`]
                }
              : { stage: null, score: 70 + ((n * 7) % 30) },
        error: null
      }
      if (outcome === 'W' || outcome === 'L') {
        const exit = outcome === 'W' ? target : sl
        trade.status = 'CLOSED'
        trade.exit_price = exit
        trade.exit_reason = outcome === 'W' ? 'TARGET' : 'STOP_LOSS'
        trade.pnl = round2((exit - entry) * qty)
        trade.exit_time = at(day, outTime)
      } else {
        const last = round2(entry * (1 + (((n % 5) - 2) * 0.006)))
        trade.last_price = last
        trade.unrealized_pnl = round2((last - entry) * qty)
      }
      trades.push(trade)
      n += 1
    })
  })

  trades.sort((a, b) => (a.entry_time < b.entry_time ? 1 : -1))
  const totalPnl = round2(trades.reduce((s, t) => s + (t.status === 'CLOSED' ? t.pnl : 0), 0))

  return {
    mode: 'paper',
    liveEnabled: false,
    strategyModes: { strategy1: 'paper', strategy2: 'paper', strategy3: 'paper' },
    enabled: true,
    config: { capitalPerTrade: CAPITAL_PER_TRADE, maxPositions: 6, stopLossPercent: 5, targetPercent: 3 },
    totalPnl,
    trades
  }
}
