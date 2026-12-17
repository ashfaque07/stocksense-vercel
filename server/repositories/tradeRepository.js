// Repository: auto-trade records, settings and run lock, stored in Redis. Everything is per user.
//
// Trades live in one hash per user per trading day: `trades:<user>:<date>`, field `<strategy>:<symbol>`.
// HSETNX on that field is what guarantees one trade per stock per strategy per day.
// Trade statuses: PENDING (reserved) -> OPEN -> CLOSED, or REJECTED.

import { redis } from './redis.js'

const SCAN_DAYS = 4 // look back this many days for OPEN trades (covers weekends)

// IST calendar date (YYYY-MM-DD), `daysAgo` days back.
const istDate = (daysAgo = 0) => new Date(Date.now() + 5.5 * 3600e3 - daysAgo * 86400e3).toISOString().slice(0, 10)

const hashKey = (userId, tradeDate) => `trades:${userId}:${tradeDate}`
const fieldOf = (strategy, symbol) => `${strategy}:${symbol}`

async function tradesOn(userId, tradeDate) {
  return Object.values((await redis().hgetall(hashKey(userId, tradeDate))) || {})
}

async function recentTrades(userId) {
  const days = await Promise.all(Array.from({ length: SCAN_DAYS }, (_, i) => tradesOn(userId, istDate(i))))
  return days.flat()
}

// Reserve (date, strategy, symbol). Returns the new trade record, or null if it already exists.
export async function reserveTrade(userId, t) {
  const record = {
    id: `${t.tradeDate}:${fieldOf(t.strategy, t.symbol)}`,
    user_id: userId,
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
  const created = await redis().hsetnx(hashKey(userId, t.tradeDate), fieldOf(t.strategy, t.symbol), record)
  return created ? record : null
}

// Merge `patch` into an existing trade.
export async function updateTrade(trade, patch) {
  const next = { ...trade, ...patch }
  await redis().hset(hashKey(trade.user_id, trade.trade_date), { [fieldOf(trade.strategy, trade.symbol)]: next })
  return next
}

export async function listOpenTrades(userId) {
  return (await recentTrades(userId)).filter((t) => t.status === 'OPEN').sort((a, b) => a.seq - b.seq)
}

// Trades reserved but never confirmed (the run died in between).
export async function listPendingTrades(userId) {
  return (await recentTrades(userId)).filter((t) => t.status === 'PENDING')
}

// Every trade record a strategy has for the day (any status).
export async function listStrategyTrades(userId, tradeDate, strategy) {
  return (await tradesOn(userId, tradeDate)).filter((t) => t.strategy === strategy)
}

// All of a user's trades, newest first.
export async function listTrades(userId, limit = 200) {
  const keys = await redis().keys(`trades:${userId}:*`)
  const days = await Promise.all(keys.map((k) => redis().hgetall(k)))
  return days
    .flatMap((h) => Object.values(h || {}))
    .sort((a, b) => b.seq - a.seq)
    .slice(0, limit)
}

// Atomic daily-limit slot for a strategy: true when one of `max` slots was taken. Concurrent runs
// cannot exceed the limit because INCR is atomic.
export async function claimSlot(userId, tradeDate, strategy, max) {
  const key = `slots:${userId}:${tradeDate}:${strategy}`
  const n = await redis().incr(key)
  await redis().expire(key, 2 * 86400)
  if (n <= max) return true
  await redis().decr(key)
  return false
}

export async function releaseSlot(userId, tradeDate, strategy) {
  await redis().decr(`slots:${userId}:${tradeDate}:${strategy}`)
}

// One cycle per user at a time. Returns a token, or null when another run holds the lock.
export async function acquireRunLock(userId, ttlMs) {
  const token = Math.random().toString(36).slice(2) + Date.now().toString(36)
  const ok = await redis().set(`run_lock:${userId}`, token, { nx: true, px: ttlMs })
  return ok ? token : null
}

export async function releaseRunLock(userId, token) {
  if ((await redis().get(`run_lock:${userId}`)) === token) await redis().del(`run_lock:${userId}`)
}

// Per-user settings. `userId` 'system' holds the optional shared Groww login used for market data.
export async function getSetting(userId, key) {
  return (await redis().get(`setting:${userId}:${key}`)) ?? null
}

export async function setSetting(userId, key, value) {
  await redis().set(`setting:${userId}:${key}`, value)
}

export async function deleteSetting(userId, key) {
  await redis().del(`setting:${userId}:${key}`)
}

// "Do this once" markers shared by all users, e.g. one channel post per stock per strategy per day.
// Returns true for the first caller, false for everyone after. The marker expires by itself.
export async function claimOnce(key, ttlSeconds) {
  return !!(await redis().set(`once:${key}`, 1, { nx: true, ex: ttlSeconds }))
}

export async function releaseOnce(key) {
  await redis().del(`once:${key}`)
}

// Removes everything stored for a user: settings (incl. encrypted Groww login), trades, daily slots, lock.
export async function deleteUserData(userId) {
  const keys = (
    await Promise.all([`setting:${userId}:*`, `trades:${userId}:*`, `slots:${userId}:*`].map((p) => redis().keys(p)))
  ).flat()
  await Promise.all([...keys, `run_lock:${userId}`].map((k) => redis().del(k)))
}
