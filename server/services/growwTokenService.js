// Service: fetches every user's Groww access token ahead of the market open, so the first trade
// cycle finds a token ready and a broken login shows up before 09:30 instead of during trading.
//
// Runs from the scheduler (GET /api/groww-token). For each user with a saved login:
//   - totp mode:     a fresh token is requested from the TOTP secret, with no human step.
//   - approval mode: the key must have been approved on Groww's website that morning. If not, Groww
//                    refuses, the error is saved for Settings and the Admin page, and the user is told.
// A token already fetched today is left alone, so running this twice costs no extra Groww request.
// Groww allows 150 token requests per day, so each user is tried a few times at most.

import { TELEGRAM } from '../config/index.js'
import { listUsers } from '../repositories/userRepository.js'
import { getSetting, setSetting } from '../repositories/tradeRepository.js'
import { growwFor, hasGrowwCredentials, getGrowwStatus } from './growwClient.js'
import { getAlertSettings } from './alertService.js'

const istDay = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10)

// Tell the user once per day that their login failed, on their own Telegram chat (when they set one).
async function notifyFailure(userId, mode, message) {
  try {
    if (!TELEGRAM.botToken) return
    const alerts = await getAlertSettings(userId)
    if (!alerts.chatId || !alerts.enabled) return
    const day = istDay()
    const sent = await getSetting(userId, 'groww_failure_notified')
    if (sent === day) return
    const hint =
      mode === 'totp'
        ? 'Check the TOTP token and secret saved in Settings.'
        : 'Approve your API key on groww.in/trade-api/api-keys, then it will work again.'
    const res = await fetch(`https://api.telegram.org/bot${TELEGRAM.botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: alerts.chatId, text: `⚠️ StockSense could not log in to Groww today.\n${message}\n${hint}` }),
      signal: AbortSignal.timeout(5000)
    })
    if (res.ok) await setSetting(userId, 'groww_failure_notified', day)
  } catch (err) {
    // Not the error object: it could carry the bot token in the request URL.
    console.error('[groww-token] could not send the failure message:', err?.message)
  }
}

async function refreshOne(user) {
  if (!(await hasGrowwCredentials(user.id))) return 'no-login'
  const g = growwFor(user.id)
  if (await g.hasTokenToday()) return 'already'
  try {
    await g.ensureToken({ forceNew: true, ignoreBackoff: true })
    return 'ok'
  } catch (err) {
    const status = await getGrowwStatus(user.id)
    console.error(`[groww-token] login failed for user ${user.id} (${status.mode}):`, err?.message)
    await notifyFailure(user.id, status.mode, err?.message || 'Groww refused the login.')
    return 'failed'
  }
}

// Counts only: no user details leave this function.
export async function refreshAllTokens() {
  const users = (await listUsers()).filter((u) => !u.disabled)
  const settled = await Promise.allSettled(users.map(refreshOne))
  const summary = { users: users.length, ok: 0, already: 0, failed: 0, noLogin: 0 }
  for (const s of settled) {
    const r = s.status === 'fulfilled' ? s.value : 'failed'
    if (r === 'ok') summary.ok++
    else if (r === 'already') summary.already++
    else if (r === 'no-login') summary.noLogin++
    else summary.failed++
  }
  return summary
}
