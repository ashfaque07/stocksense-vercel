// Service: Telegram alerts for trades a user's account enters.
//
// One message per entered trade (paper or live) with symbol, entry, target and stop-loss, sent to the
// Telegram chat id that user saved in Settings. The bot itself (TELEGRAM_BOT_TOKEN) is shared.
// Alerts can be switched on/off and chosen per strategy. Sending is best-effort: a failed alert is
// logged and never affects trading.

import { TELEGRAM } from '../config/index.js'
import { STRATEGIES } from '../../src/strategies/index.js'
import { getSetting, setSetting } from '../repositories/tradeRepository.js'

const ALERT_KEY = 'alert_settings'
const SEND_TIMEOUT_MS = 5000
const ALERT_STRATEGIES = STRATEGIES.filter((s) => !s.pending)
const CHAT_ID_RE = /^(-?\d{5,20}|@[A-Za-z0-9_]{5,32})$/

const isBotConfigured = () => !!TELEGRAM.botToken

// Defaults: alerts on, every strategy included. Nothing is sent until a chat id is saved.
export async function getAlertSettings(userId) {
  const saved = await getSetting(userId, ALERT_KEY).catch(() => null)
  const strategies = {}
  for (const s of ALERT_STRATEGIES) strategies[s.id] = saved?.strategies?.[s.id] !== false
  return { configured: isBotConfigured(), chatId: saved?.chatId || '', enabled: saved?.enabled !== false, strategies }
}

// Accepts { enabled?: boolean, strategies?: { [id]: boolean }, chatId?: string ('' clears it) }.
export async function setAlertSettings(userId, patch) {
  const fail = (message) => Object.assign(new Error(message), { status: 400 })
  const current = await getAlertSettings(userId)
  const next = { enabled: current.enabled, chatId: current.chatId, strategies: { ...current.strategies } }
  let changed = 0
  if (patch?.enabled !== undefined) {
    if (typeof patch.enabled !== 'boolean') throw fail('enabled must be true or false.')
    next.enabled = patch.enabled
    changed++
  }
  if (patch?.chatId !== undefined) {
    const chatId = String(patch.chatId).trim()
    if (chatId && !CHAT_ID_RE.test(chatId)) throw fail('Chat id must be a number (like 123456789) or @channelname.')
    next.chatId = chatId
    changed++
  }
  for (const [id, value] of Object.entries(patch?.strategies || {})) {
    if (!ALERT_STRATEGIES.some((s) => s.id === id)) throw fail('Unknown strategy.')
    if (typeof value !== 'boolean') throw fail('Strategy alert must be true or false.')
    next.strategies[id] = value
    changed++
  }
  if (!changed) throw fail('Nothing to update.')
  await setSetting(userId, ALERT_KEY, next)
  return { ...next, configured: isBotConfigured() }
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

async function sendTelegram(chatId, text) {
  const res = await fetch(`https://api.telegram.org/bot${TELEGRAM.botToken}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text }),
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS)
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error(`Telegram responded ${res.status}${data?.description ? `: ${data.description}` : ''}`)
  }
}

// Call after a trade is entered. Never throws.
export async function sendEntryAlert(userId, alert) {
  try {
    const settings = await getAlertSettings(userId)
    if (!settings.configured || !settings.chatId) return
    if (!settings.enabled || !settings.strategies[alert.strategyId]) return
    await sendTelegram(settings.chatId, buildEntryMessage(alert))
    console.log(`[alerts] sent ${alert?.symbol} (${alert?.strategyId})`)
  } catch (err) {
    // Do not log the error object: it could carry the bot token in the request URL.
    console.error(`[alerts] could not send alert for ${alert?.symbol}:`, err?.message)
  }
}
