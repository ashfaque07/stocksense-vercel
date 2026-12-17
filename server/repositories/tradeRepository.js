// Repository: auto-trade records, settings and the run lock, stored in Redis.
//
// Trades live in one hash per trading day: `trades:<date>`, field `<strategy>:<symbol>`.
// HSETNX on that field is what guarantees one trade per stock per strategy per day.
// Trade statuses: PENDING (reserved) -> OPEN -> CLOSED, or REJECTED.

import { redis } from './redis.js'

const TRADES = 'trades:'
const SETTING = 'setting:'
const LOCK_KEY = 'run_lock'
const SCAN_DAYS = 4 // look back this many days for OPEN trades (covers weekends)

// IST calendar date (YYYY-MM-DD), `daysAgo` days back.
const istDate = (daysAgo = 0) => new Date(Date.now() + 5.5 * 3600e3 - daysAgo * 86400e3).toISOString().slice(0, 10)

const hashKey = (tradeDate) => `${TRADES}${tradeDate}`
const fieldOf = (strategy, symbol) => `${strategy}:${symbol}`

async function tradesOn(tradeDate) {
  return Object.values((await redis().hgetall(hashKey(tradeDate))) || {})
}

// Reserve (date, strategy, symbol). Returns the new trade record, or null if it already exists.
export async function reserveTrade(t) {
  const id = `${t.tradeDate}:${fieldOf(t.strategy, t.symbol)}`
  const record = {
    id,
    seq: Date.now(),
    trade_date: t.tradeDate,
    symbol: t.symbol,
    mode: t.mode,
    strategy: t.strategy,
    status: 'PENDING',
    qty: t.qty,
    entry_price: t.entryPrice,
    entry_order_id: null,
    entry_time: new Date().toISOString(),
    sl_price: t.slPrice,
    target_price: t.targetPrice,
    exit_price: null,
    exit_order_id: null,
    exit_time: null,
    exit_reason: null,
    pnl: null,
    signal: t.signal ?? null,
    error: null
  }
  const created = await redis().hsetnx(hashKey(t.tradeDate), fieldOf(t.strategy, t.symbol), record)
  return created ? record : null
}

// Merge `patch` into an existing trade.
export async function updateTrade(trade, patch) {
  const next = { ...trade, ...patch }
  await redis().hset(hashKey(trade.trade_date), { [fieldOf(trade.strategy, trade.symbol)]: next })
  return next
}

export async function listOpenTrades() {
  const days = await Promise.all(Array.from({ length: SCAN_DAYS }, (_, i) => tradesOn(istDate(i))))
  return days
    .flat()
    .filter((t) => t.status === 'OPEN')
    .sort((a, b) => a.seq - b.seq)
}

// Trades reserved but never confirmed (the run died in between).
export async function listPendingTrades() {
  const days = await Promise.all(Array.from({ length: SCAN_DAYS }, (_, i) => tradesOn(istDate(i))))
  return days.flat().filter((t) => t.status === 'PENDING')
}

// Every trade record a strategy has for the day (any status).
export async function listStrategyTrades(tradeDate, strategy) {
  return (await tradesOn(tradeDate)).filter((t) => t.strategy === strategy)
}

// All trades, newest first.
export async function listTrades(limit = 200) {
  const keys = await redis().keys(`${TRADES}*`)
  const days = await Promise.all(keys.map((k) => redis().hgetall(k)))
  return days
    .flatMap((h) => Object.values(h || {}))
    .sort((a, b) => b.seq - a.seq)
    .slice(0, limit)
}

// Atomic daily-limit slot for a strategy: true when one of `max` slots was taken. Concurrent runs
// cannot exceed the limit because INCR is atomic.
export async function claimSlot(tradeDate, strategy, max) {
  const key = `slots:${tradeDate}:${strategy}`
  const n = await redis().incr(key)
  await redis().expire(key, 2 * 86400)
  if (n <= max) return true
  await redis().decr(key)
  return false
}

export async function releaseSlot(tradeDate, strategy) {
  await redis().decr(`slots:${tradeDate}:${strategy}`)
}

// Only one cycle runs at a time. Returns a token, or null when another run holds the lock.
export async function acquireRunLock(ttlMs) {
  const token = Math.random().toString(36).slice(2) + Date.now().toString(36)
  const ok = await redis().set(LOCK_KEY, token, { nx: true, px: ttlMs })
  return ok ? token : null
}

export async function releaseRunLock(token) {
  if ((await redis().get(LOCK_KEY)) === token) await redis().del(LOCK_KEY)
}

export async function getSetting(key) {
  return (await redis().get(`${SETTING}${key}`)) ?? null
}

export async function setSetting(key, value) {
  await redis().set(`${SETTING}${key}`, value)
}
