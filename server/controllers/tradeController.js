// Controller: auto-trading endpoints for the signed-in user. The router has already checked the
// session, so `userId` is trusted here and every read or write is scoped to it.

import { getTradeStatus, runCycle, setStrategyMode, setTradeConfig } from '../services/tradeService.js'
import { setAlertSettings } from '../services/alertService.js'
import { saveGrowwCredentials } from '../services/growwClient.js'
import { safeEqual } from '../utils/crypto.js'

// Vercel Cron calls with `Authorization: Bearer <CRON_SECRET>`.
export const isCron = (authorization) =>
  !!process.env.CRON_SECRET && safeEqual(`Bearer ${process.env.CRON_SECRET}`, authorization)

// kind: 'status' | 'run' | 'mode' | 'config' | 'alerts' | 'credentials'. Returns { status, body }.
export async function handleTradeRequest(kind, { method, userId, body }) {
  try {
    if (kind === 'status') {
      if (method !== 'GET') return { status: 405, body: { error: 'Method not allowed.' } }
      return { status: 200, body: await getTradeStatus(userId) }
    }
    if (method !== 'POST') return { status: 405, body: { error: 'Method not allowed.' } }
    if (kind === 'run') return { status: 200, body: await runCycle(userId) }
    if (kind === 'mode') {
      return { status: 200, body: { strategyModes: await setStrategyMode(userId, String(body?.strategy || ''), String(body?.mode || '')) } }
    }
    if (kind === 'alerts') return { status: 200, body: { alerts: await setAlertSettings(userId, body) } }
    if (kind === 'config') return { status: 200, body: { config: await setTradeConfig(userId, body) } }
    if (kind === 'credentials') return { status: 200, body: { growwCredentials: await saveGrowwCredentials(userId, body || {}) } }
    return { status: 404, body: { error: 'Not found.' } }
  } catch (err) {
    console.error('[trade] request failed:', err?.message)
    return { status: err?.status || 502, body: { error: err?.message || 'Trade request failed.' } }
  }
}

// Node (req, res) adapter.
export async function handleTrade(kind, req, res, user) {
  const out = await handleTradeRequest(kind, { method: req.method, userId: user.id, body: req.body })
  res.statusCode = out.status
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(out.body))
}
