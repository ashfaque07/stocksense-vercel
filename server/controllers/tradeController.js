// Controller: auto-trading endpoints. They reveal or change real trading data, so every request
// must carry TRADE_ADMIN_KEY in the `x-admin-key` header.

import { timingSafeEqual } from 'node:crypto'
import { AUTO_TRADE } from '../config/index.js'
import { getTradeStatus, runCycle, setStrategyMode, setTradeConfig } from '../services/tradeService.js'
import { setAlertSettings } from '../services/alertService.js'

function safeEqual(expected, provided) {
  const a = Buffer.from(String(expected || ''))
  const b = Buffer.from(String(provided || ''))
  return a.length > 0 && a.length === b.length && timingSafeEqual(a, b)
}

export const isAdmin = (provided) => safeEqual(AUTO_TRADE.adminKey, provided)

// Vercel Cron calls with `Authorization: Bearer <CRON_SECRET>`.
export const isCron = (authorization) =>
  !!process.env.CRON_SECRET && safeEqual(`Bearer ${process.env.CRON_SECRET}`, authorization)

// kind: 'status' | 'run' | 'mode' | 'config' | 'alerts'. Returns { status, body }.
export async function handleTradeRequest(kind, { method, adminKey, body }) {
  if (!AUTO_TRADE.adminKey) {
    return { status: 503, body: { error: 'Set TRADE_ADMIN_KEY to use trading endpoints.' } }
  }
  if (!isAdmin(adminKey)) return { status: 401, body: { error: 'Unauthorized.' } }

  try {
    if (kind === 'status') {
      if (method !== 'GET') return { status: 405, body: { error: 'Method not allowed.' } }
      return { status: 200, body: await getTradeStatus() }
    }
    if (method !== 'POST') return { status: 405, body: { error: 'Method not allowed.' } }
    if (kind === 'run') return { status: 200, body: await runCycle() }
    if (kind === 'mode') {
      return { status: 200, body: { strategyModes: await setStrategyMode(String(body?.strategy || ''), String(body?.mode || '')) } }
    }
    if (kind === 'alerts') return { status: 200, body: { alerts: await setAlertSettings(body) } }
    if (kind === 'config') return { status: 200, body: { config: await setTradeConfig(body) } }
    return { status: 404, body: { error: 'Not found.' } }
  } catch (err) {
    console.error('[trade] request failed:', err?.message)
    return { status: err?.status || 502, body: { error: err?.message || 'Trade request failed.' } }
  }
}

// Node (req, res) adapter. Vercel has already parsed the JSON body into req.body.
export async function handleTrade(kind, req, res) {
  const out = await handleTradeRequest(kind, { method: req.method, adminKey: req.headers['x-admin-key'], body: req.body || {} })
  res.statusCode = out.status
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(out.body))
}
