// Service layer: Telegram alerts for trades the app actually enters.
//
// One message per entered trade (paper or live) with symbol, entry, target and stop-loss.
// Alerts can be switched on/off and chosen per strategy in Settings (stored as one setting).
// Sending is best-effort: a failed alert is logged and never affects trading.

import { TELEGRAM } from '../config/index.js'
import { STRATEGIES } from '../../src/strategies/index.js'
import { getSetting, setSetting } from '../repositories/tradeRepository.js'

const ALERT_KEY = 'alert_settings'
const SEND_TIMEOUT_MS = 5000
const ALERT_STRATEGIES = STRATEGIES.filter((s) => !s.pending)

export const isTelegramConfigured = () => !!(TELEGRAM.botToken && TELEGRAM.chatId)

// Defaults: alerts on, every strategy included.
export async function getAlertSettings() {
  let saved = null
  try {
    saved = await getSetting(ALERT_KEY)
  } catch (err) {
    console.error('[alerts] could not read alert settings, using defaults:', err?.message)
  }
  const strategies = {}
  for (const s of ALERT_STRATEGIES) strategies[s.id] = saved?.strategies?.[s.id] !== false
  return { configured: isTelegramConfigured(), enabled: saved?.enabled !== false, strategies }
}

// Accepts { enabled?: boolean, strategies?: { [strategyId]: boolean } }.
export async function setAlertSettings(patch) {
  const fail = (message) => Object.assign(new Error(message), { status: 400 })
  const current = await getAlertSettings()
  const next = { enabled: current.enabled, strategies: { ...current.strategies } }
  let changed = 0
  if (patch?.enabled !== undefined) {
    if (typeof patch.enabled !== 'boolean') throw fail('enabled must be true or false.')
    next.enabled = patch.enabled
    changed++
  }
  for (const [id, value] of Object.entries(patch?.strategies || {})) {
    if (!ALERT_STRATEGIES.some((s) => s.id === id)) throw fail('Unknown strategy.')
    if (typeof value !== 'boolean') throw fail('Strategy alert must be true or false.')
    next.strategies[id] = value
    changed++
  }
  if (!changed) throw fail('Nothing to update.')
  await setSetting(ALERT_KEY, { enabled: next.enabled, strategies: next.strategies })
  return { ...next, configured: isTelegramConfigured() }
}

const price = (n) => Number(n).toFixed(2)

function buildEntryMessage({ symbol, strategyName, mode, entry, target, stopLoss, qty }) {
  return [
    `🟢 ${mode === 'live' ? 'LIVE' : 'PAPER'} BUY: ${symbol}`,
    `Strategy: ${strategyName}`,
    `💰 Entry: ${price(entry)}`,
    `🎯 Target: ${price(target)}`,
    `🛑 Stop loss: ${price(stopLoss)}`,
    `Qty: ${qty}`
  ].join('\n')
}

async function sendTelegram(text) {
  const res = await fetch(`https://api.telegram.org/bot${TELEGRAM.botToken}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: TELEGRAM.chatId, text }),
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS)
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error(`Telegram responded ${res.status}${data?.description ? `: ${data.description}` : ''}`)
  }
}

// Call after a trade is entered. Never throws.
export async function sendEntryAlert(alert) {
  try {
    if (!isTelegramConfigured()) {
      console.log(`[alerts] skipped ${alert?.symbol}: Telegram token or channel id not set`)
      return
    }
    const settings = await getAlertSettings()
    if (!settings.enabled || !settings.strategies[alert.strategyId]) {
      console.log(`[alerts] skipped ${alert?.symbol}: alerts off for ${alert?.strategyId}`)
      return
    }
    await sendTelegram(buildEntryMessage(alert))
    console.log(`[alerts] sent ${alert?.symbol} (${alert?.strategyId})`)
  } catch (err) {
    // Do not log the error object: it could carry the bot token in the request URL.
    console.error(`[alerts] could not send alert for ${alert?.symbol}:`, err?.message)
  }
}
