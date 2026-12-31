// Service layer: auto trading driven by the trending gainers snapshot. Everything is per user:
// each user has their own Groww account, settings, trades and daily limits.
//
// Every cycle (once a minute, market hours), for one user:
//   1. Exits: close open trades on stop-loss, target or the 15:15 IST square-off.
//   2. Entries: every strategy that is not "off" buys the stocks its own pick() returns, up to its
//      daily limit. A stock is bought at most once a day per strategy.
//
// Live trades rest a target + stop-loss at the broker as one OCO order (when one fills, Groww
// cancels the other), so they trigger tick by tick, not once a minute. A live trade without a
// resting OCO (placement failed) falls back to the once-a-minute price check.
//
// Sizing: floor(capital / margin per share) shares, capped at capital x maxLeverage, MIS market
// order. Paper mode (default) records trades without calling the broker. A strategy trades live
// only when the server is live (AUTO_TRADE_MODE=live), the strategy is liveCapable, and the user set
// it to "live" in Settings.

import { AUTO_TRADE } from '../config/index.js'
import { getAlertSettings, sendEntryAlert } from './alertService.js'
import { readTrending, loadHolidays, isMarketOpen, istMinutes, istHolidayKey } from './trendingService.js'
import { STRATEGIES } from '../../src/strategies/index.js'
import { getNseLtp } from './nsePrice.js'
import { growwFor, hasGrowwCredentials, getGrowwStatus, orderRef, FILLED, DEAD } from './growwClient.js'
import { listUserIds, getUser } from '../repositories/userRepository.js'
import {
  reserveTrade,
  updateTrade,
  listOpenTrades,
  listPendingTrades,
  listStrategyTrades,
  listTrades,
  claimSlot,
  releaseSlot,
  acquireRunLock,
  releaseRunLock,
  getSetting,
  setSetting
} from '../repositories/tradeRepository.js'

const ACTIVE_STRATEGIES = STRATEGIES.filter((s) => !s.pending)
const round2 = (n) => Math.round(n * 100) / 100
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Last prices: Groww first; any symbol Groww did not return (or all of them, when Groww refuses the
// call or the user has no login) comes from NSE instead. Map(symbol -> price).
async function getPrices(userId, symbols) {
  const list = [...new Set(symbols)]
  if (!list.length) return new Map()
  let prices = new Map()
  if (await hasGrowwCredentials(userId)) {
    try {
      prices = await growwFor(userId).getLtp(list)
    } catch (err) {
      console.error('[trade] Groww price lookup failed, using NSE:', err?.message)
    }
  }
  const missing = list.filter((s) => !prices.get(s))
  if (missing.length) {
    for (const [s, p] of await getNseLtp(missing).catch(() => new Map())) prices.set(s, p)
  }
  return prices
}
const TICK = 0.05
const roundDownTick = (p) => round2(Math.floor(p / TICK + 1e-9) * TICK)
const roundUpTick = (p) => round2(Math.ceil(p / TICK - 1e-9) * TICK)

// ---- Settings: per-strategy mode and trade limits ----

const STRATEGY_MODES = ['off', 'paper', 'live']
const modeKey = (id) => `strategy_mode:${id}`

export async function getStrategyModes(userId) {
  const modes = {}
  for (const s of ACTIVE_STRATEGIES) {
    const saved = await getSetting(userId, modeKey(s.id))
    modes[s.id] = STRATEGY_MODES.includes(saved) ? saved : 'paper'
  }
  return modes
}

export async function setStrategyMode(userId, strategyId, mode) {
  const fail = (message) => Object.assign(new Error(message), { status: 400 })
  const strategy = ACTIVE_STRATEGIES.find((s) => s.id === strategyId)
  if (!strategy) throw fail('Unknown strategy.')
  if (!STRATEGY_MODES.includes(mode)) throw fail('Mode must be off, paper or live.')
  if (mode === 'live' && !AUTO_TRADE.live) throw fail('Live trading is off on the server (set AUTO_TRADE_MODE=live).')
  if (mode === 'live' && !strategy.liveCapable) throw fail(`${strategy.name} is not cleared for live trading.`)
  await setSetting(userId, modeKey(strategyId), mode)
  return { [strategyId]: mode }
}

// Editable in Settings; anything not saved (or invalid) falls back to the AUTO_TRADE defaults.
// Open trades keep the stop-loss and target they were entered with.
const CONFIG_KEY = 'trade_config'
const CONFIG_FIELDS = {
  capitalPerTrade: { label: 'Trade price', min: 100, max: 100000, integer: false },
  maxPositions: { label: 'Trades per day', min: 1, max: 20, integer: true },
  stopLossPercent: { label: 'Stop loss', min: 0.5, max: 20, integer: false },
  targetPercent: { label: 'Target', min: 0.5, max: 50, integer: false }
}
const validConfigValue = (field, v) =>
  Number.isFinite(v) && v >= field.min && v <= field.max && (!field.integer || Number.isInteger(v))

export async function getTradeConfig(userId) {
  const saved = await getSetting(userId, CONFIG_KEY).catch(() => null)
  const out = {}
  for (const [key, field] of Object.entries(CONFIG_FIELDS)) {
    const v = Number(saved?.[key])
    out[key] = saved && validConfigValue(field, v) ? v : AUTO_TRADE[key]
  }
  return out
}

// Accepts any subset of the four fields. Rejects the whole update if any value is out of range.
export async function setTradeConfig(userId, patch) {
  const fail = (message) => Object.assign(new Error(message), { status: 400 })
  const next = await getTradeConfig(userId)
  let changed = 0
  for (const [key, field] of Object.entries(CONFIG_FIELDS)) {
    if (patch?.[key] === undefined || patch?.[key] === null || patch?.[key] === '') continue
    const v = Number(patch[key])
    if (!validConfigValue(field, v)) {
      throw fail(`${field.label} must be ${field.integer ? 'a whole number ' : ''}between ${field.min} and ${field.max}.`)
    }
    next[key] = v
    changed++
  }
  if (!changed) throw fail('Nothing to update.')
  await setSetting(userId, CONFIG_KEY, next)
  return next
}

// ---- Broker helpers. `u` is { userId, g }: the user and their Groww client. ----

// Wait for a market order to fill. One still unfilled after a few polls is cancelled, so we never
// track a position we don't hold. If the status cannot be read at all the order is assumed filled
// (it may well have been). Returns { filledQty, avgPrice, status, message }.
async function waitForFill(u, orderId, qty) {
  try {
    let o = null
    for (let i = 0; i < 4; i++) {
      await sleep(1500)
      o = await u.g.getOrder(orderId)
      if (FILLED.includes(o.status) || DEAD.includes(o.status)) return o
    }
    await u.g.cancelOrder(orderId).catch((err) => console.error(`[trade] cancel ${orderId} failed:`, err?.message))
    await sleep(1000)
    return await u.g.getOrder(orderId)
  } catch (err) {
    console.error(`[trade] could not confirm order ${orderId}:`, err?.message)
    return { filledQty: qty, avgPrice: null, status: 'UNCONFIRMED', message: 'fill unconfirmed' }
  }
}

// Rest the target and stop-loss at the broker. Best effort: on failure the trade is simply left
// to the once-a-minute price check. Returns the OCO id or null.
async function placeProtection(u, trade, { symbol, qty, fillPrice, slPrice, targetPrice }) {
  const stopLoss = roundDownTick(slPrice)
  const target = roundUpTick(targetPrice)
  if (!(stopLoss > 0 && stopLoss < fillPrice && target > fillPrice)) return null
  // The position can take a moment to show up at the broker, so retry once.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await u.g.createOco({ symbol, qty, target, stopLoss, ref: orderRef(trade.id, 'SELL') })
    } catch (err) {
      console.error(`[trade] OCO failed for ${symbol} (attempt ${attempt + 1}):`, err?.message)
      if (attempt === 0) await sleep(1500)
    }
  }
  return null
}

// Paper and live share one entry/exit flow; only the broker differs. Live talks to Groww. Paper fills
// instantly at the price it is given and rests no OCO, so the once-a-minute price check closes it.
const paperBroker = {
  placeOrder: async () => null,
  confirmFill: async (_orderId, qty, price) => ({ filledQty: qty, avgPrice: price, status: 'COMPLETE' }),
  protect: async () => null
}
const liveBroker = (u) => ({
  placeOrder: ({ symbol, qty, side, ref }) => u.g.placeMarketOrder({ symbol, qty, side, ref }),
  confirmFill: (orderId, qty) => waitForFill(u, orderId, qty),
  protect: (trade, args) => placeProtection(u, trade, args)
})
const brokerFor = (u, mode) => (mode === 'live' ? liveBroker(u) : paperBroker)

// Target can never exceed the day's upper circuit (unreachable otherwise).
export function cappedTarget(ltp, upperCircuit, targetPercent) {
  const target = round2(ltp * (1 + targetPercent / 100))
  const uc = Number(upperCircuit)
  return Number.isFinite(uc) && uc > 0 ? Math.min(target, uc) : target
}

// ---- Entries ----

// Today's gainers snapshot. Empty when the stored snapshot is from a previous session. Shared by all
// users, so a scheduler run that cycles several users reads it once.
let candidatesMemo = { at: 0, promise: null }
function loadCandidates() {
  if (candidatesMemo.promise && Date.now() - candidatesMemo.at < 30000) return candidatesMemo.promise
  candidatesMemo = {
    at: Date.now(),
    promise: (async () => {
      const snap = await readTrending('gainers')
      const day = istHolidayKey(snap?.dayStartedAt ? new Date(snap.dayStartedAt) : new Date())
      return { day, stocks: day === istHolidayKey() ? snap?.stocks || [] : [] }
    })().catch((err) => {
      candidatesMemo = { at: 0, promise: null }
      throw err
    })
  }
  return candidatesMemo.promise
}

// Shares to buy: capital / margin per share (leverage), never fewer than capital / price and never
// more than capital x maxLeverage. Any lookup failure keeps the plain quantity.
async function sizeOrder(u, symbol, ltp, capital) {
  const plain = Math.floor(capital / ltp)
  try {
    const margin = await u.g.getMisMarginPerShare(symbol, ltp)
    if (!margin) return plain
    const leveraged = Math.min(Math.floor(capital / margin), Math.floor((capital * AUTO_TRADE.maxLeverage) / ltp))
    return Math.max(plain, leveraged)
  } catch (err) {
    console.error(`[trade] margin lookup failed for ${symbol}, using plain quantity:`, err?.message)
    return plain
  }
}

async function enter(u, signal, tradeDate, strategy, selectedMode, cfg) {
  const { stock } = signal
  const skip = (reason) => ({ symbol: stock.symbol, action: 'skip', reason })

  const ltp = (await getPrices(u.userId, [stock.symbol])).get(stock.symbol)
  if (!ltp) return skip('no price')
  if (stock.upperCircuit && ltp >= stock.upperCircuit - 1e-9) return skip('at upper circuit')
  const qty = await sizeOrder(u, stock.symbol, ltp, cfg.capitalPerTrade)
  if (qty < 1) return skip(`price ${ltp} above capital`)

  const mode = AUTO_TRADE.live && strategy.liveCapable && selectedMode === 'live' ? 'live' : 'paper'
  const trade = await reserveTrade(u.userId, {
    tradeDate,
    symbol: stock.symbol,
    mode,
    strategy: strategy.id,
    qty,
    entryPrice: ltp,
    slPrice: round2(ltp * (1 - cfg.stopLossPercent / 100)),
    targetPrice: cappedTarget(ltp, stock.upperCircuit, cfg.targetPercent),
    signal: { stage: signal.stage ?? null, score: signal.score, tags: signal.tags }
  })
  if (!trade) return skip('already traded today')

  // Overlapping runs cannot overshoot the daily limit: the slot is claimed atomically.
  if (!(await claimSlot(u.userId, tradeDate, strategy.id, cfg.maxPositions))) {
    await updateTrade(trade, { status: 'REJECTED', error: 'Daily trade limit reached' })
    return skip('daily limit reached')
  }

  try {
    const broker = brokerFor(u, mode)
    const orderId = await broker.placeOrder({ symbol: stock.symbol, qty, side: 'BUY', ref: orderRef(trade.id, 'BUY') })
    const fill = await broker.confirmFill(orderId, qty, ltp)
    if (!fill.filledQty) throw new Error(`Entry not filled (${fill.status}): ${fill.message || 'no reason given'}`)
    const filledQty = fill.filledQty
    const fillPrice = fill.avgPrice || ltp
    const stopLoss = round2(fillPrice * (1 - cfg.stopLossPercent / 100))
    const target = cappedTarget(fillPrice, stock.upperCircuit, cfg.targetPercent)
    const ocoId = await broker.protect(trade, { symbol: stock.symbol, qty: filledQty, fillPrice, slPrice: stopLoss, targetPrice: target })
    await updateTrade(trade, {
      status: 'OPEN',
      entry_order_id: orderId,
      entry_price: fillPrice,
      qty: filledQty,
      sl_price: stopLoss,
      target_price: target,
      oco_id: ocoId
    })
    await sendEntryAlert(u.userId, {
      symbol: stock.symbol,
      strategyId: strategy.id,
      strategyName: strategy.name,
      mode,
      qty: filledQty,
      entry: fillPrice,
      target,
      stopLoss
    })
    console.log(`[trade] entered ${stock.symbol} (${strategy.id}, ${mode}) qty=${filledQty} @ ${fillPrice} oco=${ocoId || '-'}`)
    return { symbol: stock.symbol, action: 'entered', mode, qty: filledQty, price: fillPrice, protected: !!ocoId }
  } catch (err) {
    console.error(`[trade] entry failed for ${stock.symbol} (${strategy.id}, ${mode}):`, err?.message)
    await updateTrade(trade, { status: 'REJECTED', error: err?.message }).catch(() => {})
    await releaseSlot(u.userId, tradeDate, strategy.id).catch(() => {})
    return { symbol: stock.symbol, action: 'error', error: err?.message }
  }
}

async function takeEntries(u, tradeDate, cfg) {
  const modes = await getStrategyModes(u.userId)
  const strategies = ACTIVE_STRATEGIES.filter((s) => modes[s.id] !== 'off')
  if (!strategies.length) return []

  const { day, stocks } = await loadCandidates()
  if (!stocks.length) return []
  const ctx = { day, buyStages: AUTO_TRADE.buyStages, scanTime: Date.now(), targetPercent: cfg.targetPercent }

  const results = []
  for (const strategy of strategies) {
    // One strategy failing must not stop the others.
    try {
      const todays = await listStrategyTrades(u.userId, tradeDate, strategy.id)
      const traded = new Set(todays.map((t) => t.symbol)) // rejected ones too: a stock is tried once a day
      let room = cfg.maxPositions - todays.filter((t) => t.status !== 'REJECTED').length
      for (const signal of strategy.pick(stocks, ctx)) {
        if (room <= 0) break
        if (traded.has(signal.stock.symbol)) continue
        const r = await enter(u, signal, tradeDate, strategy, modes[strategy.id], cfg)
        results.push({ strategy: strategy.id, ...r })
        if (r.action === 'entered') room--
      }
    } catch (err) {
      console.error(`[trade] ${strategy.id} entries failed:`, err?.message)
      results.push({ strategy: strategy.id, action: 'error', error: err?.message })
    }
  }
  return results
}

// ---- Exits ----

// Close a live trade from the SELL the broker's OCO executed. Returns a result, or null if the
// fill is not visible yet (checked again next run).
async function closeFromBroker(u, trade) {
  const fill = await u.g.getSellFill(trade.symbol)
  if (!fill) return null
  const exitPrice = round2(fill.avgPrice)
  const reason = exitPrice >= Number(trade.entry_price) ? 'TARGET' : 'STOP_LOSS'
  const pnl = round2((exitPrice - Number(trade.entry_price)) * fill.qty)
  const note = fill.qty < trade.qty ? `Partial exit: sold ${fill.qty} of ${trade.qty}; check broker` : null
  await updateTrade(trade, {
    status: 'CLOSED',
    exit_price: exitPrice,
    exit_reason: reason,
    exit_time: new Date().toISOString(),
    pnl,
    error: note
  })
  return { symbol: trade.symbol, action: 'exited', reason, price: exitPrice, pnl, via: 'broker' }
}

// Checks the broker-side OCO of a live trade. Returns:
//   { result }  the trade was closed by the broker,
//   { trade }   the trade to carry on with (OCO dropped if it is no longer resting),
//   null        the OCO is still resting and nothing more is needed this run.
// With cancelRemaining (square-off) a resting OCO is cancelled and checked again, so the manual
// SELL can never double-sell.
async function settleOco(u, trade, { cancelRemaining = false } = {}) {
  let status = await u.g.getOcoStatus(trade.oco_id)
  if (status === 'ACTIVE' && cancelRemaining) {
    await u.g.cancelOco(trade.oco_id).catch((err) => console.error('[trade] OCO cancel failed:', err?.message))
    status = await u.g.getOcoStatus(trade.oco_id)
  }
  if (status === 'ACTIVE') return null
  if (['CANCELLED', 'EXPIRED', 'FAILED', 'REJECTED'].includes(status)) {
    return { trade: await updateTrade(trade, { oco_id: null }) } // no longer protecting: fall back to the price check
  }
  // Triggered or completed: one leg executed.
  const result = await closeFromBroker(u, trade)
  return result ? { result } : null
}

async function exitTrade(u, trade, ltp, reason) {
  let note = null
  try {
    const broker = brokerFor(u, trade.mode)
    // A SELL placed on an earlier run (record update failed) is reused: never sell twice.
    let orderId = trade.exit_order_id
    if (!orderId) {
      orderId = await broker.placeOrder({ symbol: trade.symbol, qty: trade.qty, side: 'SELL', ref: orderRef(trade.id, 'SELL') })
      if (orderId) await updateTrade(trade, { exit_order_id: orderId })
    }
    const fill = await broker.confirmFill(orderId, trade.qty, ltp)
    if (!fill.filledQty) {
      // Nothing sold: still holding, so clear the order and retry on the next run.
      await updateTrade(trade, { exit_order_id: null })
      throw new Error(`Exit not filled (${fill.status}): ${fill.message || 'no reason given'}`)
    }
    const exitQty = fill.filledQty
    const exitPrice = fill.avgPrice || ltp
    if (exitQty < trade.qty) note = `Partial exit: sold ${exitQty} of ${trade.qty}; check broker`
    const pnl = round2((exitPrice - Number(trade.entry_price)) * exitQty)
    await updateTrade(trade, {
      status: 'CLOSED',
      exit_price: exitPrice,
      exit_order_id: orderId,
      exit_reason: reason,
      exit_time: new Date().toISOString(),
      pnl,
      error: note
    })
    return { symbol: trade.symbol, action: 'exited', reason, price: exitPrice, pnl }
  } catch (err) {
    // The trade stays OPEN, so the next run retries the exit.
    console.error(`[trade] exit failed for ${trade.symbol}:`, err?.message)
    return { symbol: trade.symbol, action: 'error', error: err?.message }
  }
}

async function manageExits(u, mins) {
  const open = await listOpenTrades(u.userId)
  if (!open.length) return []
  const squareOff = mins >= AUTO_TRADE.squareOffMin
  const prices = await getPrices(u.userId, open.map((t) => t.symbol)).catch((err) => {
    console.error('[trade] price lookup failed:', err?.message)
    return new Map()
  })

  const results = []
  for (let trade of open) {
    try {
      if (trade.oco_id) {
        const settled = await settleOco(u, trade, { cancelRemaining: squareOff })
        if (settled?.result) {
          results.push(settled.result)
          continue
        }
        if (!settled?.trade) continue // OCO still resting (or fill not visible yet)
        trade = settled.trade
      }
      const px = prices.get(trade.symbol)
      let reason = null
      if (squareOff) reason = 'SQUAREOFF'
      else if (px && px <= Number(trade.sl_price)) reason = 'STOP_LOSS'
      else if (px && px >= Number(trade.target_price)) reason = 'TARGET'
      if (reason) results.push(await exitTrade(u, trade, px || Number(trade.entry_price), reason))
    } catch (err) {
      console.error(`[trade] exit check failed for ${trade.symbol}:`, err?.message)
      results.push({ symbol: trade.symbol, action: 'error', error: err?.message })
    }
  }
  return results
}

// ---- Recovery ----

// A trade left PENDING means a run died after reserving it. A paper trade is simply dropped. A live
// trade is looked up at the broker by its order reference: a fill becomes an OPEN trade (with its
// target and stop-loss), anything else is rejected. If the lookup fails it is retried next run.
const PENDING_STALE_MS = 2 * 60 * 1000
async function recoverPending(u) {
  for (const t of await listPendingTrades(u.userId)) {
    if (Date.now() - new Date(t.entry_time).getTime() < PENDING_STALE_MS) continue
    try {
      const reject = async (why) => {
        await updateTrade(t, { status: 'REJECTED', error: why })
        await releaseSlot(u.userId, t.trade_date, t.strategy).catch(() => {})
      }
      if (t.mode !== 'live') {
        await reject('Run interrupted before the entry was confirmed')
        continue
      }
      const order = await u.g.getOrderByRef(orderRef(t.id, 'BUY'))
      if (!order || !order.filledQty) {
        if (order && !DEAD.includes(order.status)) await u.g.cancelOrder(order.orderId).catch(() => {})
        await reject(`Entry not filled (${order?.status || 'no order found at broker'})`)
        continue
      }
      const fillPrice = order.avgPrice || Number(t.entry_price)
      const ocoId = await placeProtection(u, t, {
        symbol: t.symbol,
        qty: order.filledQty,
        fillPrice,
        slPrice: Number(t.sl_price),
        targetPrice: Number(t.target_price)
      })
      await updateTrade(t, {
        status: 'OPEN',
        entry_order_id: order.orderId,
        entry_price: fillPrice,
        qty: order.filledQty,
        oco_id: ocoId,
        error: 'Recovered from broker after an interrupted run'
      })
      console.error(`[trade] recovered ${t.symbol} from broker: ${order.filledQty} @ ${fillPrice}`)
    } catch (err) {
      console.error(`[trade] could not recover ${t.symbol}:`, err?.message)
    }
  }
}

// ---- Cycle ----

const LOCK_TTL_MS = 3 * 60 * 1000

// One cycle for one user: recovery, exits, then (before square-off) new entries. Safe to run every
// minute. A cycle still running for the same user blocks the next one, so slow runs cannot overlap.
// With `entries: false` (a disabled user) open positions are still managed and exited, but nothing new
// is bought.
export async function runCycle(userId, { entries = true } = {}) {
  if (!(await hasGrowwCredentials(userId))) return { skipped: 'no Groww credentials saved', results: [] }
  const lock = await acquireRunLock(userId, LOCK_TTL_MS)
  if (!lock) return { skipped: 'previous run still active', results: [] }
  try {
    await loadHolidays()
    if (!isMarketOpen()) return { skipped: 'market closed', results: [] }

    const mins = istMinutes()
    if (mins < AUTO_TRADE.entryStartMin || mins > AUTO_TRADE.squareOffMin + 10) {
      return { skipped: 'outside trading window', results: [] }
    }

    const u = { userId, g: growwFor(userId) }
    const cfg = await getTradeConfig(userId)
    await recoverPending(u).catch((err) => console.error('[trade] pending recovery failed:', err?.message))
    const results = await manageExits(u, mins)
    if (entries && mins < AUTO_TRADE.squareOffMin) results.push(...(await takeEntries(u, istHolidayKey(), cfg)))
    return { mode: AUTO_TRADE.live ? 'live' : 'paper', results }
  } finally {
    await releaseRunLock(userId, lock).catch(() => {})
  }
}

// Scheduler entry point: one cycle per registered user, in parallel. One user's failure never
// affects the others. Returns counts only (no user details).
export async function runAllUsers() {
  await loadHolidays()
  const ids = await listUserIds()
  const settled = await Promise.allSettled(
    ids.map(async (id) => {
      const user = await getUser(id)
      return user ? runCycle(id, { entries: !user.disabled }) : { skipped: 'user removed', results: [] }
    })
  )
  const summary = { users: ids.length, ran: 0, skipped: 0, failed: 0, actions: 0 }
  settled.forEach((s, i) => {
    if (s.status === 'rejected') {
      summary.failed++
      console.error(`[trade] cycle failed for user ${ids[i]}:`, s.reason?.message)
    } else if (s.value.skipped) {
      summary.skipped++
    } else {
      summary.ran++
      summary.actions += s.value.results.length
    }
  })
  return summary
}

// ---- Status for the UI ----

export async function getTradeStatus(userId) {
  const rows = await listTrades(userId)
  // Attach the latest price and unrealized P&L to open trades.
  const symbols = [...new Set(rows.filter((t) => t.status === 'OPEN').map((t) => t.symbol))]
  const prices = await getPrices(userId, symbols).catch(() => new Map())
  const trades = rows.map((t) => {
    const last = t.status === 'OPEN' ? prices.get(t.symbol) : null
    return last ? { ...t, last_price: last, unrealized_pnl: round2((last - Number(t.entry_price)) * Number(t.qty)) } : t
  })
  const closed = trades.filter((t) => t.status === 'CLOSED')
  return {
    mode: AUTO_TRADE.live ? 'live' : 'paper',
    liveEnabled: AUTO_TRADE.live,
    strategyModes: await getStrategyModes(userId),
    alerts: await getAlertSettings(userId),
    growwCredentials: await getGrowwStatus(userId),
    enabled: AUTO_TRADE.enabled,
    config: { ...(await getTradeConfig(userId)), buyStages: AUTO_TRADE.buyStages },
    totalPnl: round2(closed.reduce((sum, t) => sum + Number(t.pnl || 0), 0)),
    trades
  }
}
