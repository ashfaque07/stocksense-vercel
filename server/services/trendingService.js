// Service layer: fetches live trending stocks (top gainers / losers) from NSE.
//
// We try NSE's JSON API directly (no cookies) first, which usually works and
// avoids downloading a heavy HTML page just to obtain cookies. Only if that
// fails (NSE bot-protection challenges some datacenter IPs) do we fall back to
// the cookie handshake and retry. We read the "All Securities" (allSec) bucket.
//
// A daily snapshot is persisted so every stock keeps a `createdAt` (set when
// the trading day starts, i.e. the first refresh at/after 09:00 IST) and a
// `modifiedAt` (updated on every 5-minute refresh).

import {
  IST_OFFSET_MIN,
  MARKET_OPEN_MIN,
  TRENDING_START_MIN,
  MARKET_CLOSE_MIN,
  NSE_BASE,
  NSE_PATHS
} from '../config/index.js'
import { readSnapshot, writeSnapshot } from '../repositories/trendingRepository.js'
import { ensureHolidays, isHoliday } from './holidayService.js'
import { recommendBestSymbols } from './trendingAnalysisService.js'
import { fetchNseJson } from './nseClient.js'
import { fetchGrowwMovers } from './growwMovers.js'

// Minimum minutes between AI best-pick runs.
const AI_PICK_INTERVAL_MIN = 5

// Public type -> NSE `index` query value. NSE spells losers as "loosers".
const NSE_INDEX = { gainers: 'gainers', losers: 'loosers' }

// Parse a value NSE may send either as a plain number or as a pre-formatted
// Indian-abbreviated string ("1,234", "17.97 L", "92.23 Cr", "4.5 K") into an
// absolute number. Returns null for missing / unparseable values.
function parseIndianAbbrev(value) {
  if (value === null || value === undefined) return null
  if (typeof value === 'number') return Number.isNaN(value) ? null : value

  const s = String(value).trim()
  if (s === '' || s === '-') return null

  const match = s.replace(/,/g, '').match(/^([\d.]+)\s*(cr|l|k)?$/i)
  if (!match) return null

  const num = Number(match[1])
  if (Number.isNaN(num)) return null

  const unit = (match[2] || '').toLowerCase()
  const multiplier = unit === 'cr' ? 1e7 : unit === 'l' ? 1e5 : unit === 'k' ? 1e3 : 1
  return num * multiplier
}

// Map a raw NSE security row into a clean, UI-friendly object.
function normalizeStock(row) {
  return {
    symbol: row.symbol,
    series: row.series || '',
    ltp: row.ltp ?? null,
    open: row.open_price ?? null,
    high: row.high_price ?? null,
    low: row.low_price ?? null,
    prevClose: row.prev_price ?? null,
    change: row.net_price ?? null,
    percentChange: row.perChange ?? null,
    // NSE now returns these as pre-formatted strings with Indian abbreviations
    // (e.g. "17.97 L", "92.23 Cr") instead of plain numbers. Parse them back to
    // numbers so the UI can sort/format them: volume as a share count, turnover
    // as ₹ lakh (the unit fmtCompact expects).
    volume: parseIndianAbbrev(row.trade_quantity),
    turnover: (t => (t == null ? null : t / 1e5))(parseIndianAbbrev(row.turnover))
  }
}

// Fetch extra per-symbol details from NSE's GetQuoteApi endpoint. The
// gainers/losers list is sparse, so this fills in fields it omits:
//   - circuit (price-band) limits: `priceInfo.priceBand` is the "lower-upper"
//     circuit price string (e.g. "1020.30-1530.30") and `ppriceBand` the band %.
//   - `metaData.averagePrice`: NSE's official session VWAP (updates on every
//     trade while the market is live), preferred over computing it ourselves.
// Add more fields here as needed. Best-effort: any failure yields nulls so the
// stock still shows without the extra info.
async function fetchSymbolDetails(symbol) {
  try {
    const json = await fetchNseJson(`${NSE_BASE}${NSE_PATHS.equityInfo}${encodeURIComponent(symbol)}`);
    const resp = json?.equityResponse?.[0] || {}
    const p = resp.priceInfo || {}
    const m = resp.metaData || {}
    const t = resp.tradeInfo || {}
    const toNum = (v) => {
      const n = Number(String(v ?? '').replace(/,/g, '').trim())
      return Number.isFinite(n) ? n : null
    }
    const [lower, upper] = String(p.priceBand ?? '').split('-')
    return {
      lowerCircuit: toNum(lower),
      upperCircuit: toNum(upper),
      priceBand: p.ppriceBand ?? null,
      vwap: toNum(m.averagePrice),
      marketCap: toNum(t.totalMarketCap),
      isin: m.isinCode ?? m.isin ?? null
    }
  } catch (err) {
    console.error(`[trending] symbol details fetch failed for ${symbol}:`, err?.message)
    return { lowerCircuit: null, upperCircuit: null, priceBand: null, vwap: null, marketCap: null, isin: null }
  }
}

// Enrich each stock with extra per-symbol details, fetching all symbols in
// parallel.
async function enrichWithSymbolDetails(stocks) {
  const details = await Promise.all(stocks.map((s) => fetchSymbolDetails(s.symbol)));
  return stocks.map((s, i) => ({ ...s, ...details[i] }))
}

// Fetch the top gainers or losers from NSE's direct API ("All Securities"
// bucket), falling back to Groww market data when NSE is unreachable.
export async function getTrendingStocks(rawType = 'gainers') {
  const type = NSE_INDEX[rawType] ? rawType : 'gainers'

  try {
    const json = await fetchNseJson(
      `${NSE_BASE}${NSE_PATHS.liveAnalysisVariations}?index=${NSE_INDEX[type]}`
    )
    const bucket = json.allSec
    const rows = Array.isArray(bucket?.data) ? bucket.data : []
    if (rows.length) {
      const stocks = await enrichWithSymbolDetails(rows.map(normalizeStock))
      console.log(`[trending] ${type}: ${rows.length} rows via nse`)
      return {
        source: 'live',
        via: 'nse',
        type,
        timestamp: bucket?.timestamp || null,
        count: rows.length,
        stocks
      }
    }
    console.error('[trending] NSE returned no rows, falling back to Groww')
  } catch (err) {
    console.error('[trending] NSE fetch failed, falling back to Groww:', err?.message)
  }

  const stocks = await fetchGrowwMovers(type)
  console.log(`[trending] ${type}: ${stocks.length} rows via groww`)

  return {
    source: 'live',
    via: 'groww',
    type,
    timestamp: new Date().toISOString(),
    count: stocks.length,
    stocks
  }
}

// ---------------------------------------------------------------------------
// IST helpers + daily snapshot with created / modified timestamps
// ---------------------------------------------------------------------------

// Shift a date into IST and expose it via UTC getters so date math is simple.
function toIst(date = new Date()) {
  return new Date(date.getTime() + IST_OFFSET_MIN * 60 * 1000)
}

// Calendar day key (YYYY-MM-DD) in IST, used to detect a new trading day.
function istDayKey(date = new Date()) {
  const d = toIst(date)
  return `${d.getUTCFullYear()}-${d.getUTCMonth() + 1}-${d.getUTCDate()}`
}

// Minutes since IST midnight, used to gate market hours.
export function istMinutes(date = new Date()) {
  const d = toIst(date)
  return d.getUTCHours() * 60 + d.getUTCMinutes()
}

// Zero-padded IST date key (YYYY-MM-DD) matching the holiday-list format.
export function istHolidayKey(date = new Date()) {
  const d = toIst(date)
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(d.getUTCDate()).padStart(2, '0')
  return `${d.getUTCFullYear()}-${mm}-${dd}`
}

// True when NSE is a trading day: Mon–Fri and not a public holiday. The holiday
// check uses whatever is currently loaded in memory (dynamic NSE list or the
// static fallback); call `loadHolidays()` first for the dynamic data.
export function isTradingDay(date = new Date()) {
  const d = toIst(date)
  const day = d.getUTCDay() // 0 = Sun, 6 = Sat
  if (day === 0 || day === 6) return false
  return !isHoliday(istHolidayKey(date))
}

// Preload the dynamic holiday list (NSE API, cached) into memory so the
// synchronous `isTradingDay` / `isMarketOpen` checks are accurate.
export async function loadHolidays(date = new Date()) {
  await ensureHolidays(toIst(date).getUTCFullYear())
}

// True when the NSE market is open (09:00–15:30 IST) on a trading day
// (excludes weekends and public holidays).
export function isMarketOpen(date = new Date()) {
  if (!isTradingDay(date)) return false
  const mins = istMinutes(date)
  return mins >= MARKET_OPEN_MIN && mins <= MARKET_CLOSE_MIN
}

// Fetch live data and merge it into the persisted snapshot. Stocks already in
// the snapshot keep their original `createdAt`; new ones get `createdAt = now`.
// Stocks that were present earlier today but are missing from the latest live
// response are kept, flagged `stale: true`, and pushed to the end of the list.
// At the start of a new trading day the snapshot is reset so every stock's
// `createdAt` marks the 09:00 IST day start.
export async function refreshTrending(rawType = 'gainers') {
  const type = NSE_INDEX[rawType] ? rawType : 'gainers'

  // Outside 09:00-15:30 IST on a trading day, never fetch or reset: serve the stored snapshot.
  const mins = istMinutes()
  if (!isTradingDay() || mins < TRENDING_START_MIN || mins > MARKET_CLOSE_MIN) {
    const cached = await readSnapshot(type)
    return {
      source: 'cache',
      marketOpen: false,
      type,
      dayStartedAt: cached?.dayStartedAt || null,
      updatedAt: cached?.updatedAt || null,
      timestamp: cached?.timestamp || null,
      count: cached?.stocks?.length || 0,
      stocks: cached?.stocks || []
    }
  }

  const live = await getTrendingStocks(type)
  const prev = await readSnapshot(type)

  const now = new Date().toISOString()
  const isNewDay = !prev?.dayStartedAt || istDayKey(new Date(prev.dayStartedAt)) !== istDayKey()

  const prevBySymbol = new Map((prev?.stocks || []).map((s) => [s.symbol, s]))
  const liveSymbols = new Set(live.stocks.map((s) => s.symbol))

  // Current live stocks (fresh data). Each stock keeps a `history` array with a
  // snapshot of its % change (and LTP) at every refresh, so the UI can show how
  // the stock moved over the trading day.
  const fresh = live.stocks.map((s) => {
    const existing = isNewDay ? null : prevBySymbol.get(s.symbol)
    const prevHistory = existing?.history || []
    return {
      ...s,
      createdAt: existing?.createdAt || now,
      modifiedAt: now,
      stale: false,
      // Preserve a previous AI recommendation (and the time it was made) so a
      // stock stays flagged for the rest of the trading day once picked.
      aiRecommended: existing?.aiRecommended || false,
      aiRecommendedAt: existing?.aiRecommendedAt || null,
      history: [
        ...prevHistory,
        { time: now, percentChange: s.percentChange ?? null, ltp: s.ltp ?? null, vwap: s.vwap ?? null, turnover: s.turnover ?? null }
      ]
    }
  })

  // Ask the AI to flag the best 3 genuine opportunities from the fresh list.
  // Existing recommendations are preserved; newly picked stocks are flagged and
  // stamped with the time they were recommended. Best-effort: if the AI is
  // unconfigured or fails, nothing new is flagged and the refresh still succeeds.
  // The AI call only runs every AI_PICK_INTERVAL_MIN minutes (it is the slow,
  // costly step); in between, refreshes just update prices.
  const aiDue =
    isNewDay || !prev?.aiRunAt || Date.now() - new Date(prev.aiRunAt).getTime() >= AI_PICK_INTERVAL_MIN * 60 * 1000
  const aiRunAt = aiDue ? now : prev?.aiRunAt || null
  const recommended = new Set(aiDue ? await recommendBestSymbols(type, fresh, 3) : [])
  for (const s of fresh) {
    if (recommended.has(String(s.symbol).toUpperCase())) {
      s.aiRecommended = true
      if (!s.aiRecommendedAt) s.aiRecommendedAt = now
    }
  }

  // Stocks seen earlier today but absent from this refresh: keep last-known
  // values, mark stale, and don't touch `modifiedAt` (data wasn't updated).
  const stale = isNewDay
    ? []
    : (prev?.stocks || [])
        .filter((s) => !liveSymbols.has(s.symbol))
        .map((s) => ({ ...s, stale: true }))

  // Stale rows go to the end of the list.
  const stocks = [...fresh, ...stale]

  const snapshot = {
    type,
    dayStartedAt: isNewDay ? now : prev.dayStartedAt,
    updatedAt: now,
    aiRunAt,
    via: live.via,
    timestamp: live.timestamp,
    count: stocks.length,
    stocks
  }

  await writeSnapshot(type, snapshot)

  return { source: 'live', marketOpen: isMarketOpen(), ...snapshot }
}

// Read the persisted snapshot for the endpoint. Falls back to a live refresh
// when nothing has been stored yet (first load, or local development where no
// scheduler runs).
export async function readTrending(rawType = 'gainers') {
  const type = NSE_INDEX[rawType] ? rawType : 'gainers'
  const snapshot = await readSnapshot(type)
  // Only serve the cache when it belongs to the current IST trading day.
  // A snapshot from a previous day would otherwise leak yesterday's stocks
  // until the scheduler runs its first refresh.
  const isFromToday =
    snapshot?.dayStartedAt && istDayKey(new Date(snapshot.dayStartedAt)) === istDayKey()
  if (isFromToday && Array.isArray(snapshot.stocks) && snapshot.stocks.length) {
    return { source: 'cache', marketOpen: isMarketOpen(), ...snapshot }
  }

  // No snapshot for today yet. While the market is closed (non-trading day, or a
  // trading day before 09:00 IST open / after 15:30 IST close) we must NOT fetch
  // or start a new day — that would clear the list and repopulate it with the
  // previous session's data, and start "today" early. Serve the last stored
  // snapshot as-is so the previous (stale) stocks stay visible until the market
  // opens; `refreshTrending` only resets and fetches during market hours.
  await loadHolidays()
  if (!isMarketOpen() && snapshot?.stocks?.length) {
    return {
      source: 'cache',
      marketOpen: false,
      type,
      dayStartedAt: snapshot.dayStartedAt || null,
      updatedAt: snapshot.updatedAt || null,
      timestamp: snapshot.timestamp || null,
      count: snapshot.stocks.length,
      stocks: snapshot.stocks
    }
  }

  return refreshTrending(type)
}
