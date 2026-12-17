// Single Vercel function serving every /api/* route (keeps cold starts and function count low).
//
// Access rules:
//   - /api/auth-*                         public (auth-login, auth-register, auth-logout, auth-me)
//   - /api/admin-*                        signed-in admins only (ADMIN_EMAILS)
//
// Paths are a single segment (auth-login, not auth/login): on Vercel the [...route] catch-all did not
// match nested paths for this project, so nested ones returned a platform 404.
//   - GET /api/trade-run, /api/trending-refresh, /api/groww-token   scheduled jobs, need `Authorization: Bearer <CRON_SECRET>`
//   - everything else                     needs a signed-in user (session cookie)

import { AUTO_TRADE } from '../server/config/index.js'
import { handleAuth } from '../server/controllers/authController.js'
import { handleAdmin } from '../server/controllers/adminController.js'
import { handleGetModels } from '../server/controllers/modelsController.js'
import { handleGetTrending, handleRefreshTrending } from '../server/controllers/trendingController.js'
import { handleAnalyzeTrending } from '../server/controllers/trendingAnalysisController.js'
import { handleTrade, isCron } from '../server/controllers/tradeController.js'
import { runAllUsers } from '../server/services/tradeService.js'
import { refreshAllTokens } from '../server/services/growwTokenService.js'
import { currentUser } from '../server/services/authService.js'

const TRADE_KINDS = {
  trades: 'status',
  'trade-run': 'run',
  'trade-mode': 'mode',
  'trade-config': 'config',
  'trade-alerts': 'alerts',
  'trade-credentials': 'credentials'
}

const json = (res, status, body) => {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(body))
}

// Cross-site form posts are refused: a browser's Origin must match this host.
function sameOrigin(req) {
  const origin = req.headers.origin
  if (!origin) return true
  try {
    return new URL(origin).host === req.headers.host
  } catch {
    return false
  }
}

export default async function handler(req, res) {
  const route = new URL(req.url, 'http://localhost').pathname.replace(/^\/api\/?/, '').replace(/\/$/, '')
  if (!req.body || typeof req.body !== 'object') req.body = {}

  try {
    if (req.method !== 'GET' && req.method !== 'HEAD' && !sameOrigin(req)) {
      return json(res, 403, { error: 'Cross-site request refused.' })
    }

    if (route.startsWith('auth-')) return await handleAuth(route.slice(5), req, res)

    // Scheduled jobs.
    if (req.method === 'GET' && (route === 'trade-run' || route === 'trending-refresh' || route === 'groww-token')) {
      if (!isCron(req.headers.authorization)) return json(res, 401, { error: 'Unauthorized.' })
      if (route === 'trending-refresh') return await handleRefreshTrending(req, res)
      if (route === 'groww-token') return json(res, 200, await refreshAllTokens())
      if (!AUTO_TRADE.enabled) return json(res, 200, { skipped: 'AUTO_TRADE_ENABLED is not true' })
      return json(res, 200, await runAllUsers())
    }

    const user = await currentUser(req)
    if (!user) return json(res, 401, { error: 'Sign in required.' })

    if (route.startsWith('admin-')) return await handleAdmin(route.slice(6), req, res, user)
    if (route === 'models') return await handleGetModels(req, res)
    if (route === 'trending') return await handleGetTrending(req, res)
    if (route === 'analyze-trending') return await handleAnalyzeTrending(req, res)
    if (TRADE_KINDS[route]) return await handleTrade(TRADE_KINDS[route], req, res, user)
    return json(res, 404, { error: 'Not found.' })
  } catch (err) {
    console.error(`[api] /${route} failed:`, err)
    if (!res.headersSent) json(res, 500, { error: err?.status ? err.message : 'Internal error.' })
    else res.end()
  }
}
