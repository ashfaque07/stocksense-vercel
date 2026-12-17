// Controller: streams an AI "best pick" analysis over the trending stocks list.

import { isAiConfigured } from '../services/analysisService.js'
import { streamTrendingAnalysis } from '../services/trendingAnalysisService.js'

export async function handleAnalyzeTrending(req, res) {
  if (req.method !== 'POST') {
    res.statusCode = 405
    res.end('Method not allowed')
    return
  }

  if (!isAiConfigured()) {
    res.statusCode = 503
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ error: 'AI provider not configured. Set an AI provider key and models.' }))
    return
  }

  // Vercel has already parsed the JSON body into req.body.
  const body = req.body && typeof req.body === 'object' ? req.body : {}
  const type = body?.type === 'losers' ? 'losers' : 'gainers'
  const stocks = Array.isArray(body?.stocks) ? body.stocks : []
  if (!stocks.length) {
    res.statusCode = 400
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ error: 'Missing trending stocks list.' }))
    return
  }

  res.setHeader('Content-Type', 'text/plain; charset=utf-8')
  res.setHeader('Cache-Control', 'no-cache')

  try {
    for await (const token of streamTrendingAnalysis(type, stocks, body?.model)) {
      res.write(token)
    }
  } catch (err) {
    console.error('[trending] best-pick analysis stream failed:', err)
    if (!res.headersSent) res.statusCode = 502
    res.write(`\n\n[Analysis failed: ${err.message}]`)
  } finally {
    res.end()
  }
}
