// Fallback source for top gainers / losers when NSE's own API is unreachable.
// Groww has no movers endpoint, so every NSE equity is priced and ranked by % change
// against the previous close, then the top few get a full quote.

// Shared market data, so it uses the system Groww login from the environment (GROWW_API_KEY / GROWW_API_SECRET).

import { growwFor, SYSTEM_USER } from './growwClient.js'

const groww = growwFor(SYSTEM_USER)

const INSTRUMENTS_URL = 'https://growwapi-assets.groww.in/instruments/instrument.csv'
const TOP_N = 20
const SCAN_TTL_MS = 60 * 1000

let universe = { at: 0, list: [] }
let scan = { at: 0, promise: null }

const round2 = (v) => (Number.isFinite(Number(v)) && v !== null ? Number(Number(v).toFixed(2)) : null)

// NSE regular-series equities: [{ symbol, isin }].
async function loadUniverse() {
  if (universe.list.length && Date.now() - universe.at < 12 * 3600e3) return universe.list
  const res = await fetch(INSTRUMENTS_URL, { signal: AbortSignal.timeout(30000) })
  if (!res.ok) throw new Error(`Groww instruments HTTP ${res.status}`)
  const [head, ...rows] = (await res.text()).split(/\r?\n/).filter(Boolean)
  const col = Object.fromEntries(head.split(',').map((name, i) => [name.trim(), i]))
  const list = []
  for (const line of rows) {
    const c = line.split(',')
    if (c[col.exchange] === 'NSE' && c[col.segment] === 'CASH' && c[col.instrument_type] === 'EQ' && c[col.series] === 'EQ') {
      list.push({ symbol: c[col.trading_symbol], isin: c[col.isin] || null })
    }
  }
  universe = { at: Date.now(), list }
  return list
}

// Every equity ranked by % change, best first. Shared by the gainers and losers calls.
function rankedMovers() {
  if (scan.promise && Date.now() - scan.at < SCAN_TTL_MS) return scan.promise
  scan = {
    at: Date.now(),
    promise: (async () => {
      const list = await loadUniverse()
      const symbols = list.map((i) => i.symbol)
      const [ltps, ohlcs] = await Promise.all([groww.getLtp(symbols), groww.getOhlc(symbols)])
      return list
        .map((i) => ({ ...i, pct: ltps.has(i.symbol) && ohlcs.get(i.symbol)?.close ? (ltps.get(i.symbol) / ohlcs.get(i.symbol).close - 1) * 100 : null }))
        .filter((i) => i.pct !== null)
        .sort((a, b) => b.pct - a.pct)
    })().catch((err) => {
      scan = { at: 0, promise: null }
      throw err
    })
  }
  return scan.promise
}

// Returns rows shaped like the NSE-derived stock objects used by trendingService.
export async function fetchGrowwMovers(type) {
  const ranked = await rankedMovers()
  const top = (type === 'losers' ? [...ranked].reverse() : ranked).slice(0, TOP_N)

  const stocks = []
  for (const { symbol, isin } of top) {
    const q = await groww.getQuote(symbol)
    const ltp = Number(q.last_price)
    const prevClose = Number(q.ohlc?.close)
    if (!(ltp > 0)) continue
    const volume = Number(q.volume) || 0
    const pct = round2(q.day_change_perc)
    stocks.push({
      symbol,
      series: 'EQ',
      ltp,
      open: q.ohlc?.open ?? null,
      high: q.ohlc?.high ?? null,
      low: q.ohlc?.low ?? null,
      prevClose: prevClose > 0 ? prevClose : null,
      change: pct,
      percentChange: pct,
      volume,
      // Traded value (VWAP x volume) in rupees lakh, like NSE's turnover.
      turnover: ((Number(q.average_price) || ltp) * volume) / 1e5,
      lowerCircuit: round2(q.lower_circuit_limit),
      upperCircuit: round2(q.upper_circuit_limit),
      priceBand: null,
      vwap: round2(q.average_price),
      marketCap: Number(q.market_cap) || null,
      isin
    })
  }
  return stocks
}
