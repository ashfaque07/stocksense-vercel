// Dummy backend for local UI testing. Replaces window.fetch for /api/* requests
// with fixture data, so every page works without the proxy server or API keys.
// Enabled via ?mock=1 (see flag.js). Loaded lazily; never used in normal runs.

import { getMockDelay } from './flag.js'
import { buildDummyTradesPayload } from './dummyTrades.js'

const MIN = 60000
const iso = (d) => new Date(d).toISOString()
const ymd = (d) => new Date(d).toISOString().slice(0, 10)
const addDays = (n) => ymd(Date.now() + n * 86400000)

// ---------- Trending ----------
// [symbol, ltp, prevClose, volume, turnoverLakh, marketCapRs]
const GAINERS = [
  ['PRAXIS-RE3', 0.03, 0.02, 1.53e7, 460, 2.1e8],
  ['GOYALALUM', 8.28, 6.9, 9.14e6, 757, 1.18e9],
  ['DELTACORP', 85.6, 71.34, 6.65e6, 5690, 2.29e10],
  ['KITEX', 153.58, 127.99, 2.97e6, 43934, 3.06e10],
  ['OMAXAUTO', 230, 194.76, 1.26e6, 2900, 4.9e9],
  ['KELLTONTEC', 12.99, 11.25, 2.99e6, 388, 6.9e9],
  ['PILANIINVS', 4370, 3900, 8.2e4, 3580, 4.4e10],
  ['INDOBORAX', 386.4, 333.3, 4.1e5, 1580, 1.2e10]
]
const LOSERS = [
  ['SHUKRAMED', 118.4, 131.6, 7.2e5, 850, 3.4e9],
  ['CENTENKA', 842.1, 925.0, 1.1e5, 926, 1.5e10],
  ['RVHL', 61.25, 66.9, 2.4e6, 1470, 9.8e9],
  ['SIUNIV', 15.3, 16.7, 3.9e6, 597, 2.2e9]
]

function buildStock([symbol, ltp, prev, volume, turnover, marketCap], i, gainers) {
  const pct = +(((ltp - prev) / prev) * 100).toFixed(2)
  const high = +(Math.max(ltp, prev) * (gainers ? 1 : 1.01)).toFixed(2)
  const low = +(Math.min(ltp, prev) * (gainers ? 0.99 : 1)).toFixed(2)
  const vwap = +(ltp * (gainers ? 0.965 : 1.02)).toFixed(2)
  const now = Date.now()
  const history = Array.from({ length: 6 }, (_, k) => {
    const f = (k + 1) / 6
    return {
      time: iso(now - (5 - k) * 15 * MIN),
      percentChange: +(pct * (0.45 + 0.55 * f)).toFixed(2),
      ltp: +(prev + (ltp - prev) * (0.45 + 0.55 * f)).toFixed(2),
      vwap: +(vwap * (0.97 + 0.03 * f)).toFixed(2),
      turnover: +(turnover * f).toFixed(0)
    }
  })
  return {
    symbol,
    series: 'EQ',
    ltp,
    open: +(prev * 1.01).toFixed(2),
    high,
    low,
    prevClose: prev,
    change: +(ltp - prev).toFixed(2),
    percentChange: pct,
    volume,
    turnover,
    marketCap,
    vwap,
    upperCircuit: +(prev * 1.2).toFixed(2),
    lowerCircuit: +(prev * 0.8).toFixed(2),
    priceBand: '20',
    createdAt: iso(now - 4 * 3600e3),
    modifiedAt: iso(now - 2 * MIN),
    stale: false,
    aiRecommended: gainers && [1, 2, 3, 4, 5].includes(i),
    aiRecommendedAt: gainers && [1, 2, 3, 4, 5].includes(i) ? iso(now - 90 * MIN) : null,
    history
  }
}

const trendingPayload = (type) => {
  const rows = type === 'losers' ? LOSERS : GAINERS
  const stocks = rows.map((r, i) => buildStock(r, i, type !== 'losers'))
  return {
    source: 'live',
    marketOpen: true,
    dayStartedAt: iso(Date.now() - 5 * 3600e3),
    updatedAt: iso(Date.now() - 2 * MIN),
    timestamp: new Date().toLocaleString('en-GB'),
    count: stocks.length,
    stocks
  }
}

// ---------- Report ----------
const VERDICTS = [
  ['Low-cap Momentum', [['MOM', 'Strong momentum on high volume', 'positive'], ['VWAP', 'Trading above VWAP', 'positive'], ['CAP', 'Small cap: higher risk', 'negative']]],
  ['Upper Circuit (Small/Micro Cap)', [['UC', 'Hit the upper circuit', 'positive'], ['LIQ', 'Exit may be difficult', 'negative']]],
  ['High-activity Mover', [['VOL', 'Volume well above average', 'positive'], ['VWAP', 'Trading above VWAP', 'positive']]]
]
const reportPayload = (today) => {
  const days = today ? [0] : [0, -1, -2]
  const records = days.flatMap((d) =>
    GAINERS.slice(2, 5).map((r, i) => {
      const s = buildStock(r, i, true)
      const [category, statements] = VERDICTS[i % VERDICTS.length]
      return {
        ...s,
        date: addDays(d),
        ltp: +(s.ltp * (1 + d * 0.01)).toFixed(2),
        verdict: { category, statements: statements.map(([code, text, tone]) => ({ code, text, tone })) }
      }
    })
  )
  return { source: 'cache', count: records.length, records }
}

// ---------- IPOs ----------
const IPOS = [
  ['NovaTech Electronics Ltd.', 'IPO', 'Upcoming', '₹360 - ₹380', '₹1,200 Cr', '39', '₹45 (11.8%)', 11.8, 4, '—'],
  ['GreenGrid Infra Ltd.', 'IPO', 'Upcoming', '₹142 - ₹150', '₹750 Cr', '100', '₹12 (8.0%)', 8, 3, '—'],
  ['Aarav Foods Ltd.', 'IPO', 'Open', '₹210 - ₹221', '₹540 Cr', '67', '₹18 (8.1%)', 8.1, 4, '2.4x'],
  ['Zenith Pharma SME', 'SME', 'Open', '₹95', '₹32 Cr', '1200', '₹5 (5.3%)', 5.3, 2, '6.1x'],
  ['Kiran Logistics Ltd.', 'IPO', 'Closing Today', '₹300 - ₹315', '₹880 Cr', '47', '₹-4 (-1.3%)', -1.3, 1, '1.1x'],
  ['Helios Solar Ltd.', 'IPO', 'Closed', '₹88 - ₹93', '₹410 Cr', '161', '₹21 (22.6%)', 22.6, 5, '48.2x'],
  ['Meera Textiles SME', 'SME', 'Closed', '₹70', '₹21 Cr', '2000', '₹0 (0%)', 0, 0, '0.9x'],
  ['Orbit Semiconductors Ltd.', 'IPO', 'Listed', '₹450 - ₹475', '₹2,100 Cr', '31', '₹60 (12.6%)', 12.6, 4, '35.0x']
].map(([company, type, status, priceBand, issueSize, lotSize, gmp, gmpPercent, ratingValue, subscription], i) => ({
  id: String(i + 1),
  company,
  type,
  status,
  gmp,
  gmpAmount: 0,
  gmpPercent,
  rating: '🔥'.repeat(ratingValue) || '—',
  ratingValue,
  subscription,
  price: priceBand,
  priceBand,
  issueSize,
  lotSize,
  pe: '24.5',
  anchor: i % 2 === 0,
  openDate: addDays(i - 3),
  closeDate: addDays(i - 1),
  boaDate: addDays(i + 2),
  listingDate: addDays(i + 4),
  updatedOn: new Date().toLocaleDateString('en-GB'),
  detailUrl: ''
}))

// ---------- Upcoming results ----------
const RESULTS = [
  ['KITEX', 'Kitex Garments Ltd'], ['OMAXAUTO', 'Omax Autos Ltd'], ['JINDRILL', 'Jindal Drilling & Industries Ltd'],
  ['PRAXIS', 'Praxis Home Retail Ltd'], ['GOYALALUM', 'Goyal Aluminiums Ltd'], ['DELTACORP', 'Delta Corp Ltd'],
  ['PILANIINVS', 'Pilani Investment & Industries'], ['INDOBORAX', 'Indo Borax & Chemicals Ltd'],
  ['KELLTONTEC', 'Kellton Tech Solutions Ltd'], ['CENTENKA', 'Century Enka Ltd'], ['SHUKRAMED', 'Shukra Pharmaceuticals Ltd'],
  ['RVHL', 'Ravinder Heights Ltd']
].map(([symbol, company], i) => ({
  symbol,
  company,
  isin: `INE00${100 + i}A01012`,
  date: iso(`${addDays(1 + (i % 9))}T10:00:00+05:30`),
  dateLabel: addDays(1 + (i % 9)),
  purpose: i % 3 === 0 ? 'Financial Results/Dividend' : 'Financial Results',
  description: 'To consider and approve the unaudited financial results for the quarter ended 31 Dec 2026.',
  broadcastDate: ''
}))
const resultsDetail = (symbol) => ({
  source: 'nse',
  timestamp: iso(Date.now()),
  faceValue: 2,
  quarters: ['30-SEP-2026', '30-JUN-2026', '31-MAR-2026', '31-DEC-2025'].map((end, i) => ({
    periodFrom: '',
    periodTo: end,
    revenue: 420.5 - i * 12.3,
    profitBeforeTax: 64.2 - i * 3.1,
    netProfit: 48.7 - i * 2.4,
    eps: +(6.2 - i * 0.3).toFixed(2)
  })),
  quote: { ltp: 153.58, marketCap: 3.06e10, yearHigh: 180.4, yearLow: 71.2, symbol }
})

// ---------- Auto trading ----------
const tradesPayload = () => buildDummyTradesPayload()

// ---------- AI text (streamed) ----------
const AI = {
  ipo: '## Verdict: **Subscribe (moderate)**\n\n- **GMP** is positive and steady.\n- Valuation is in line with listed peers.\n- Anchor book is strong.\n\n| Factor | View |\n|---|---|\n| Growth | Good |\n| Risk | Medium |\n\n_Dummy analysis for local testing._',
  stock: '## Fundamental snapshot\n\n- **Revenue growth:** steady, mid-teens.\n- **Margins:** stable.\n- **Debt:** low.\n\n### Takeaway\nHealthy business; watch valuation after the recent run-up.\n\n_Dummy analysis for local testing._',
  forecast: '## 1–4 week outlook\n\n| Scenario | Range | Probability |\n|---|---|---|\n| Bullish | +8% to +12% | 35% |\n| Base | -2% to +5% | 45% |\n| Bearish | -8% to -4% | 20% |\n\n_Dummy forecast for local testing._',
  trending: '## Best pick: **KITEX**\n\nStrong volume, price above VWAP, dividend trigger nearby.\n\n- Entry: near VWAP pullback\n- Stop-loss: below day low\n\n_Dummy analysis for local testing._',
  results: '## What to expect\n\n- Revenue likely up 8–12% YoY.\n- Margin pressure from input costs.\n- Watch guidance on the next quarter.\n\n_Dummy preview for local testing._',
  sectors: '## Sector rotation\n\n| Sector | Trend |\n|---|---|\n| IT | Inflow |\n| Banking | Inflow |\n| Pharma | Inflow |\n| Energy | Outflow |\n| FMCG | Outflow |\n\n_Dummy analysis for local testing._'
}

function streamText(text, signal) {
  const enc = new TextEncoder()
  const chunks = text.match(/[\s\S]{1,24}/g) || []
  let i = 0
  const body = new ReadableStream({
    async pull(controller) {
      if (signal?.aborted) return controller.error(new DOMException('Aborted', 'AbortError'))
      if (i >= chunks.length) return controller.close()
      await new Promise((r) => setTimeout(r, 30))
      controller.enqueue(enc.encode(chunks[i++]))
    }
  })
  return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
}

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

function route(url, init) {
  const { pathname, searchParams } = new URL(url, window.location.origin)
  const signal = init?.signal
  switch (pathname) {
    case '/api/models': return json({ models: ['openai/gpt-oss-120b', 'gemini-2.5-flash', 'llama-3.3-70b'], default: 'openai/gpt-oss-120b' })
    case '/api/trending': return json(trendingPayload(searchParams.get('type')))
    case '/api/report': return json(reportPayload(searchParams.get('today') === '1'))
    case '/api/ipos': return json({ source: 'live', ipos: IPOS })
    case '/api/results': return json({ source: 'live', timestamp: iso(Date.now()), count: RESULTS.length, results: RESULTS })
    case '/api/results-detail': return json(resultsDetail(searchParams.get('symbol')))
    case '/api/trades': return json(tradesPayload())
    case '/api/trade-run': return json({ mode: 'paper', results: [{ symbol: 'KITEX', action: 'hold' }] })
    case '/api/trade-token': return json({ ok: true })
    case '/api/trade-credentials': return json({ growwCredentials: { configured: true, mode: 'totp', token: { ok: true, error: null }, tokenError: null } })
    case '/api/trade-mode': return json({ strategyModes: { strategy1: 'paper', strategy2: 'paper', strategy3: 'paper' } })
    case '/api/trade-alerts': return json({ alerts: { configured: true, chatId: '', enabled: true, strategies: { strategy1: true, strategy2: true, strategy3: true } } })
    case '/api/trade-config': {
      let body = {}
      try { body = JSON.parse(init?.body || '{}') } catch { /* ignore */ }
      return json({ config: { capitalPerTrade: 1000, maxPositions: 6, stopLossPercent: 5, targetPercent: 3, ...body } })
    }
    case '/api/analyze': return streamText(AI.ipo, signal)
    case '/api/analyze-stock': return streamText(AI.stock, signal)
    case '/api/forecast-stock': return streamText(AI.forecast, signal)
    case '/api/analyze-trending': return streamText(AI.trending, signal)
    case '/api/analyze-results': return streamText(AI.results, signal)
    case '/api/sector-rotation': return streamText(AI.sectors, signal)
    default: return null
  }
}

export function installMockApi() {
  const realFetch = window.fetch.bind(window)
  const delay = getMockDelay()
  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input?.url || String(input)
    if (!/^(https?:\/\/[^/]+)?\/api\//.test(url)) return realFetch(input, init)
    await new Promise((r) => setTimeout(r, delay))
    return route(url, init) || json({ error: `No mock for ${url}` }, 404)
  }
  console.info(`[mock] Dummy API enabled, ${delay}ms latency (use ?mockDelay=ms to change, ?mock=0 to disable)`)
}
