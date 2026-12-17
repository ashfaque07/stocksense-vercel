// Service: Telegram alerts for trades a user's account enters.
//
// Two destinations, both best-effort (a failed alert is logged and never affects trading):
//   - The server-wide channel (STOCKSENSE_CHANNEL_ID): one post per stock per strategy per day, however
//     many users enter it, with no quantity or user details. Not affected by users' alert switches.
//   - The user's own chat id from Settings: one message per trade of theirs (paper or live) with the
//     quantity, respecting that user's on/off and per-strategy switches.
// The bot itself (TELEGRAM_BOT_TOKEN) is shared.

import { TELEGRAM } from '../config/index.js'
import { STRATEGIES } from '../../src/strategies/index.js'
import { getSetting, setSetting, claimOnce, releaseOnce } from '../repositories/tradeRepository.js'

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

// The channel post: same levels, but nothing that belongs to one user (quantity, paper/live).
function buildChannelMessage({ symbol, strategyName, entry, target, stopLoss }) {
  return [
    `🟢 BUY: ${symbol}`,
    `Strategy: ${strategyName}`,
    `💰 Entry: ${price(entry)}`,
    `🎯 Target: ${price(target)}`,
    `🛑 Stop loss: ${price(stopLoss)}`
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

// Posts to the shared channel once per (day, strategy, stock). The marker is taken before sending so
// simultaneous users cannot both post, and released if sending fails so a later user can retry.
async function sendToChannel(alert) {
  const day = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10)
  const key = `channel:${day}:${alert.strategyId}:${alert.symbol}`
  if (!(await claimOnce(key, 2 * 86400))) return
  try {
    await sendTelegram(TELEGRAM.channelId, buildChannelMessage(alert))
    console.log(`[alerts] channel ${alert.symbol} (${alert.strategyId})`)
  } catch (err) {
    await releaseOnce(key).catch(() => {})
    throw err
  }
}

async function sendToUser(userId, alert) {
  const settings = await getAlertSettings(userId)
  if (!settings.chatId || !settings.enabled || !settings.strategies[alert.strategyId]) return
  // Someone who entered the channel as their own chat id would otherwise get every post twice.
  if (settings.chatId.toLowerCase() === TELEGRAM.channelId.toLowerCase()) return
  await sendTelegram(settings.chatId, buildEntryMessage(alert))
  console.log(`[alerts] sent ${alert.symbol} (${alert.strategyId})`)
}

// Call after a trade is entered. Never throws, and one destination failing does not stop the other.
export async function sendEntryAlert(userId, alert) {
  if (!isBotConfigured()) return
  const jobs = [sendToUser(userId, alert)]
  if (TELEGRAM.channelId) jobs.push(sendToChannel(alert))
  const results = await Promise.allSettled(jobs)
  for (const r of results) {
    // Do not log the error object: it could carry the bot token in the request URL.
    if (r.status === 'rejected') console.error(`[alerts] could not send alert for ${alert?.symbol}:`, r.reason?.message)
  }
}
