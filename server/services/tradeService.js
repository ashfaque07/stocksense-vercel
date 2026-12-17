// Service layer: auto trading driven by the trending gainers snapshot.
//
// Every cycle (once a minute, market hours):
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
// only when the server is live (AUTO_TRADE_MODE=live), the strategy is liveCapable, and it was set
// to "live" in Settings.

import { AUTO_TRADE } from '../config/index.js'
import { getAlertSettings, sendEntryAlert } from './alertService.js'
import { readTrending, loadHolidays, isMarketOpen, istMinutes, istHolidayKey } from './trendingService.js'
import { STRATEGIES } from '../../src/strategies/index.js'
import * as groww from './growwClient.js'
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
const TICK = 0.05
const roundDownTick = (p) => round2(Math.floor(p / TICK + 1e-9) * TICK)
const roundUpTick = (p) => round2(Math.ceil(p / TICK - 1e-9) * TICK)

// ---- Settings: per-strategy mode and trade limits ----

const STRATEGY_MODES = ['off', 'paper', 'live']
const modeKey = (id) => `strategy_mode:${id}`

export async function getStrategyModes() {
  const modes = {}
  for (const s of ACTIVE_STRATEGIES) {
    const saved = await getSetting(modeKey(s.id))
    modes[s.id] = STRATEGY_MODES.includes(saved) ? saved : 'paper'
  }
  return modes
}

export async function setStrategyMode(strategyId, mode) {
  const fail = (message) => Object.assign(new Error(message), { status: 400 })
  const strategy = ACTIVE_STRATEGIES.find((s) => s.id === strategyId)
  if (!strategy) throw fail('Unknown strategy.')
  if (!STRATEGY_MODES.includes(mode)) throw fail('Mode must be off, paper or live.')
  if (mode === 'live' && !AUTO_TRADE.live) throw fail('Live trading is off on the server (set AUTO_TRADE_MODE=live).')
  if (mode === 'live' && !strategy.liveCapable) throw fail(`${strategy.name} is not cleared for live trading.`)
  await setSetting(modeKey(strategyId), mode)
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

export async function getTradeConfig() {
  const saved = await getSetting(CONFIG_KEY).catch(() => null)
  const out = {}
  for (const [key, field] of Object.entries(CONFIG_FIELDS)) {
    const v = Number(saved?.[key])
    out[key] = saved && validConfigValue(field, v) ? v : AUTO_TRADE[key]
  }
  return out
}

// Accepts any subset of the four fields. Rejects the whole update if any value is out of range.
export async function setTradeConfig(patch) {
  const fail = (message) => Object.assign(new Error(message), { status: 400 })
  const next = await getTradeConfig()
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
  await setSetting(CONFIG_KEY, next)
  return next
}

// ---- Broker helpers ----

// Wait for a market order to fill. One still unfilled after a few polls is cancelled, so we never
// track a position we don't hold. If the status cannot be read at all the order is assumed filled
// (it may well have been). Returns { filledQty, avgPrice, status, message }.
async function waitForFill(orderId, qty) {
  try {
    let o = null
    for (let i = 0; i < 4; i++) {
      await sleep(1500)
      o = await groww.getOrder(orderId)
      if (groww.FILLED.includes(o.status) || groww.DEAD.includes(o.status)) return o
    }
    await groww.cancelOrder(orderId).catch((err) => console.error(`[trade] cancel ${orderId} failed:`, err?.message))
    await sleep(1000)
    return await groww.getOrder(orderId)
  } catch (err) {
    console.error(`[trade] could not confirm order ${orderId}:`, err?.message)
    return { filledQty: qty, avgPrice: null, status: 'UNCONFIRMED', message: 'fill unconfirmed' }
  }
}

// Rest the target and stop-loss at the broker. Best effort: on failure the trade is simply left
// to the once-a-minute price check. Returns the OCO id or null.
async function placeProtection(trade, { symbol, qty, fillPrice, slPrice, targetPrice }) {
  const stopLoss = roundDownTick(slPrice)
  const target = roundUpTick(targetPrice)
  if (!(stopLoss > 0 && stopLoss < fillPrice && target > fillPrice)) return null
  // The position can take a moment to show up at the broker, so retry once.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await groww.createOco({ symbol, qty, target, stopLoss, ref: groww.orderRef(trade.id, 'SELL') })
    } catch (err) {
      console.error(`[trade] OCO failed for ${symbol} (attempt ${attempt + 1}):`, err?.message)
      if (attempt === 0) await sleep(1500)
    }
  }
  return null
}

// Target can never exceed the day's upper circuit (unreachable otherwise).
export function cappedTarget(ltp, upperCircuit, targetPercent) {
  const target = round2(ltp * (1 + targetPercent / 100))
  const uc = Number(upperCircuit)
  return Number.isFinite(uc) && uc > 0 ? Math.min(target, uc) : target
}

// ---- Entries ----

// Today's gainers snapshot. Empty when the stored snapshot is from a previous session.
async function loadCandidates() {
  const snap = await readTrending('gainers')
  const day = istHolidayKey(snap?.dayStartedAt ? new Date(snap.dayStartedAt) : new Date())
  return { day, stocks: day === istHolidayKey() ? snap?.stocks || [] : [] }
}

// Shares to buy: capital / margin per share (leverage), never fewer than capital / price and never
// more than capital x maxLeverage. Any lookup failure keeps the plain quantity.
async function sizeOrder(symbol, ltp, capital) {
  const plain = Math.floor(capital / ltp)
  try {
    const margin = await groww.getMisMarginPerShare(symbol, ltp)
    if (!margin) return plain
    const leveraged = Math.min(Math.floor(capital / margin), Math.floor((capital * AUTO_TRADE.maxLeverage) / ltp))
    return Math.max(plain, leveraged)
  } catch (err) {
    console.error(`[trade] margin lookup failed for ${symbol}, using plain quantity:`, err?.message)
    return plain
  }
}

async function enter(signal, tradeDate, strategy, selectedMode, cfg) {
  const { stock } = signal
  const skip = (reason) => ({ symbol: stock.symbol, action: 'skip', reason })

  const ltp = await groww.getLastPrice(stock.symbol)
  if (!ltp) return skip('no price')
  if (stock.upperCircuit && ltp >= stock.upperCircuit - 1e-9) return skip('at upper circuit')
  const qty = await sizeOrder(stock.symbol, ltp, cfg.capitalPerTrade)
  if (qty < 1) return skip(`price ${ltp} above capital`)

  const mode = AUTO_TRADE.live && strategy.liveCapable && selectedMode === 'live' ? 'live' : 'paper'
  const trade = await reserveTrade({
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
  if (!(await claimSlot(tradeDate, strategy.id, cfg.maxPositions))) {
    await updateTrade(trade, { status: 'REJECTED', error: 'Daily trade limit reached' })
    return skip('daily limit reached')
  }

  try {
    let orderId = null
    let filledQty = qty
    let fillPrice = ltp
    if (mode === 'live') {
      orderId = await groww.placeMarketOrder({ symbol: stock.symbol, qty, side: 'BUY', ref: groww.orderRef(trade.id, 'BUY') })
      const fill = await waitForFill(orderId, qty)
      if (!fill.filledQty) throw new Error(`Entry not filled (${fill.status}): ${fill.message || 'no reason given'}`)
      filledQty = fill.filledQty
      fillPrice = fill.avgPrice || ltp
    }
    const stopLoss = round2(fillPrice * (1 - cfg.stopLossPercent / 100))
    const target = cappedTarget(fillPrice, stock.upperCircuit, cfg.targetPercent)
    const ocoId =
      mode === 'live'
        ? await placeProtection(trade, { symbol: stock.symbol, qty: filledQty, fillPrice, slPrice: stopLoss, targetPrice: target })
        : null
    await updateTrade(trade, {
      status: 'OPEN',
      entry_order_id: orderId,
      entry_price: fillPrice,
      qty: filledQty,
      sl_price: stopLoss,
      target_price: target,
      oco_id: ocoId
    })
    await sendEntryAlert({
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
    await releaseSlot(tradeDate, strategy.id).catch(() => {})
    return { symbol: stock.symbol, action: 'error', error: err?.message }
  }
}

async function takeEntries(tradeDate, cfg) {
  const modes = await getStrategyModes()
  const strategies = ACTIVE_STRATEGIES.filter((s) => modes[s.id] !== 'off')
  if (!strategies.length) return []

  const { day, stocks } = await loadCandidates()
  if (!stocks.length) return []
  const ctx = { day, buyStages: AUTO_TRADE.buyStages, scanTime: Date.now(), targetPercent: cfg.targetPercent }

  const results = []
  for (const strategy of strategies) {
    // One strategy failing must not stop the others.
    try {
      const todays = await listStrategyTrades(tradeDate, strategy.id)
      const traded = new Set(todays.map((t) => t.symbol)) // rejected ones too: a stock is tried once a day
      let room = cfg.maxPositions - todays.filter((t) => t.status !== 'REJECTED').length
      for (const signal of strategy.pick(stocks, ctx)) {
        if (room <= 0) break
        if (traded.has(signal.stock.symbol)) continue
        const r = await enter(signal, tradeDate, strategy, modes[strategy.id], cfg)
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
async function closeFromBroker(trade) {
  const fill = await groww.getSellFill(trade.symbol)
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
async function settleOco(trade, { cancelRemaining = false } = {}) {
  let status = await groww.getOcoStatus(trade.oco_id)
  if (status === 'ACTIVE' && cancelRemaining) {
    await groww.cancelOco(trade.oco_id).catch((err) => console.error(`[trade] OCO cancel failed:`, err?.message))
    status = await groww.getOcoStatus(trade.oco_id)
  }
  if (status === 'ACTIVE') return null
  if (['CANCELLED', 'EXPIRED', 'FAILED', 'REJECTED'].includes(status)) {
    return { trade: await updateTrade(trade, { oco_id: null }) } // no longer protecting: fall back to the price check
  }
  // Triggered or completed: one leg executed.
  const result = await closeFromBroker(trade)
  return result ? { result } : null
}

async function exitTrade(trade, ltp, reason) {
  let exitPrice = ltp
  let exitQty = trade.qty
  let orderId = null
  let note = null
  try {
    if (trade.mode === 'live') {
      // A SELL placed on an earlier run (record update failed) is reused: never sell twice.
      orderId = trade.exit_order_id
      if (!orderId) {
        orderId = await groww.placeMarketOrder({ symbol: trade.symbol, qty: trade.qty, side: 'SELL', ref: groww.orderRef(trade.id, 'SELL') })
        await updateTrade(trade, { exit_order_id: orderId })
      }
      const fill = await waitForFill(orderId, trade.qty)
      if (!fill.filledQty) {
        // Nothing sold: still holding, so clear the order and retry on the next run.
        await updateTrade(trade, { exit_order_id: null })
        throw new Error(`Exit not filled (${fill.status}): ${fill.message || 'no reason given'}`)
      }
      exitQty = fill.filledQty
      exitPrice = fill.avgPrice || ltp
      if (exitQty < trade.qty) note = `Partial exit: sold ${exitQty} of ${trade.qty}; check broker`
    }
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

async function manageExits(mins) {
  const open = await listOpenTrades()
  if (!open.length) return []
  const squareOff = mins >= AUTO_TRADE.squareOffMin
  const prices = await groww.getLtp([...new Set(open.map((t) => t.symbol))]).catch((err) => {
    console.error('[trade] price lookup failed:', err?.message)
    return new Map()
  })

  const results = []
  for (let trade of open) {
    try {
      if (trade.mode === 'live' && trade.oco_id) {
        const settled = await settleOco(trade, { cancelRemaining: squareOff })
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
      if (reason) results.push(await exitTrade(trade, px || Number(trade.entry_price), reason))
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
async function recoverPending() {
  for (const t of await listPendingTrades()) {
    if (Date.now() - new Date(t.entry_time).getTime() < PENDING_STALE_MS) continue
    try {
      const reject = async (why) => {
        await updateTrade(t, { status: 'REJECTED', error: why })
        await releaseSlot(t.trade_date, t.strategy).catch(() => {})
      }
      if (t.mode !== 'live') {
        await reject('Run interrupted before the entry was confirmed')
        continue
      }
      const order = await groww.getOrderByRef(groww.orderRef(t.id, 'BUY'))
      if (!order || !order.filledQty) {
        if (order && !groww.DEAD.includes(order.status)) await groww.cancelOrder(order.orderId).catch(() => {})
        await reject(`Entry not filled (${order?.status || 'no order found at broker'})`)
        continue
      }
      const fillPrice = order.avgPrice || Number(t.entry_price)
      const ocoId = await placeProtection(t, {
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

// One cycle: recovery, exits, then (before square-off) new entries. Safe to run every minute. A
// cycle still running blocks the next one, so slow runs cannot overlap.
export async function runCycle() {
  const lock = await acquireRunLock(LOCK_TTL_MS)
  if (!lock) return { skipped: 'previous run still active', results: [] }
  try {
    await loadHolidays()
    if (!isMarketOpen()) return { skipped: 'market closed', results: [] }

    const mins = istMinutes()
    if (mins < AUTO_TRADE.entryStartMin || mins > AUTO_TRADE.squareOffMin + 10) {
      return { skipped: 'outside trading window', results: [] }
    }

    const cfg = await getTradeConfig()
    await recoverPending().catch((err) => console.error('[trade] pending recovery failed:', err?.message))
    const results = await manageExits(mins)
    if (mins < AUTO_TRADE.squareOffMin) results.push(...(await takeEntries(istHolidayKey(), cfg)))
    return { mode: AUTO_TRADE.live ? 'live' : 'paper', results }
  } finally {
    await releaseRunLock(lock).catch(() => {})
  }
}

// ---- Status for the UI ----

export async function getTradeStatus() {
  const rows = await listTrades()
  // Attach the latest price and unrealized P&L to open trades.
  const symbols = [...new Set(rows.filter((t) => t.status === 'OPEN').map((t) => t.symbol))]
  const prices = symbols.length ? await groww.getLtp(symbols).catch(() => new Map()) : new Map()
  const trades = rows.map((t) => {
    const last = t.status === 'OPEN' ? prices.get(t.symbol) : null
    return last ? { ...t, last_price: last, unrealized_pnl: round2((last - Number(t.entry_price)) * Number(t.qty)) } : t
  })
  const closed = trades.filter((t) => t.status === 'CLOSED')
  return {
    mode: AUTO_TRADE.live ? 'live' : 'paper',
    liveEnabled: AUTO_TRADE.live,
    strategyModes: await getStrategyModes(),
    alerts: await getAlertSettings(),
    enabled: AUTO_TRADE.enabled,
    config: { ...(await getTradeConfig()), buyStages: AUTO_TRADE.buyStages },
    totalPnl: round2(closed.reduce((sum, t) => sum + Number(t.pnl || 0), 0)),
    trades
  }
}
