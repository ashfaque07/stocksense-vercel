// Single Vercel function serving every /api/* route (keeps cold starts and function count low).
// Scheduled jobs (see vercel.json "crons") hit GET /api/trade-run and GET /api/trending-refresh
// with `Authorization: Bearer <CRON_SECRET>`.

import { AUTO_TRADE } from '../server/config/index.js'
import { handleGetModels } from '../server/controllers/modelsController.js'
import { handleGetTrending, handleRefreshTrending } from '../server/controllers/trendingController.js'
import { handleAnalyzeTrending } from '../server/controllers/trendingAnalysisController.js'
import { handleTrade, isCron } from '../server/controllers/tradeController.js'
import { runCycle } from '../server/services/tradeService.js'

const TRADE_KINDS = {
  trades: 'status',
  'trade-run': 'run',
  'trade-mode': 'mode',
  'trade-config': 'config',
  'trade-alerts': 'alerts'
}

const json = (res, status, body) => {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(body))
}

export default async function handler(req, res) {
  const route = new URL(req.url, 'http://localhost').pathname.replace(/^\/api\/?/, '').replace(/\/$/, '')
  const cron = req.method === 'GET' && isCron(req.headers.authorization)

  try {
    if (route === 'models') return await handleGetModels(req, res)
    if (route === 'trending') return await handleGetTrending(req, res)
    if (route === 'analyze-trending') return await handleAnalyzeTrending(req, res)

    // Scheduled jobs.
    if (route === 'trending-refresh') {
      if (!cron) return json(res, 401, { error: 'Unauthorized.' })
      return await handleRefreshTrending(req, res)
    }
    if (route === 'trade-run' && req.method === 'GET') {
      if (!cron) return json(res, 401, { error: 'Unauthorized.' })
      if (!AUTO_TRADE.enabled) return json(res, 200, { skipped: 'AUTO_TRADE_ENABLED is not true' })
      return json(res, 200, await runCycle())
    }

    if (TRADE_KINDS[route]) return await handleTrade(TRADE_KINDS[route], req, res)
    return json(res, 404, { error: 'Not found.' })
  } catch (err) {
    console.error(`[api] /${route} failed:`, err)
    if (!res.headersSent) json(res, 500, { error: err?.message || 'Internal error.' })
    else res.end()
  }
}
