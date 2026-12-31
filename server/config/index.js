// Application configuration and constants.

// Indian market (NSE) hours in IST.
export const IST_OFFSET_MIN = 5 * 60 + 30 // UTC+5:30
export const MARKET_OPEN_MIN = 9 * 60 + 15 // 09:15 IST
export const TRENDING_START_MIN = 9 * 60 + 15 // 09:15 IST, trending refresh starts
export const MARKET_CLOSE_MIN = 15 * 60 + 30 // 15:30 IST

// NSE trading holidays (market fully closed) as IST YYYY-MM-DD strings.
// Static fallback only: the live list is fetched from NSE and cached (see holidayService.js).
export const NSE_HOLIDAYS = new Set([
  // 2026
  '2026-01-26', // Republic Day
  '2026-03-04', // Holi
  '2026-03-21', // Id-Ul-Fitr (Ramzan Id)
  '2026-03-31', // Ram Navami
  '2026-04-01', // Mahavir Jayanti
  '2026-04-03', // Good Friday
  '2026-04-14', // Dr. Baba Saheb Ambedkar Jayanti
  '2026-05-01', // Maharashtra Day
  '2026-05-28', // Bakri Id
  '2026-08-15', // Independence Day
  '2026-08-25', // Ganesh Chaturthi
  '2026-10-02', // Mahatma Gandhi Jayanti / Dussehra
  '2026-10-20', // Diwali (tentative)
  '2026-11-10', // Guru Nanak Jayanti
  '2026-12-25' // Christmas
])

// NSE site base URL and the paths used by the trending, holiday and quote services.
export const NSE_BASE = 'https://www.nseindia.com'
export const NSE_PATHS = {
  home: '/',
  topGainersLosers: '/market-data/top-gainers-losers',
  holidayMaster: '/api/holiday-master?type=trading',
  liveAnalysisVariations: '/api/live-analysis-variations',
  equityInfo: '/api/NextApi/apiClient/GetQuoteApi?functionName=getSymbolData&marketType=N&series=EQ&symbol='
}

// Live news enrichment for the trending best-pick analysis (Google News RSS, no key).
export const NEWS_RSS_HOST = 'https://news.google.com/rss/search'
export const NEWS_MAX_PER_SYMBOL = Number(process.env.NEWS_MAX_PER_SYMBOL) || 3
export const NEWS_MAX_AGE_HOURS = Number(process.env.NEWS_MAX_AGE_HOURS) || 72
export const NEWS_CACHE_TTL_MS = Number(process.env.NEWS_CACHE_TTL_MS) || 15 * 60 * 1000
export const NEWS_FETCH_CONCURRENCY = Number(process.env.NEWS_FETCH_CONCURRENCY) || 4
export const NEWS_FETCH_TIMEOUT_MS = Number(process.env.NEWS_FETCH_TIMEOUT_MS) || 6000

// AI providers (OpenAI-compatible endpoints). A provider is active only when its
// API key AND its comma-separated *_MODELS env var are set.
const splitModels = (value) =>
  String(value || '')
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean)

const PROVIDER_DEFS = [
  {
    name: 'groq',
    apiKey: process.env.GROQ_API_KEY || '',
    baseUrl: process.env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1',
    models: splitModels(process.env.GROQ_MODELS)
  },
  {
    name: 'gemini',
    apiKey: process.env.GEMINI_API_KEY || '',
    baseUrl: process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai',
    models: splitModels(process.env.GEMINI_MODELS)
  },
  {
    name: 'openai',
    apiKey: process.env.OPENAI_API_KEY || '',
    baseUrl: process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
    models: splitModels(process.env.OPENAI_MODELS)
  },
  {
    name: 'nvidia',
    apiKey: process.env.NVIDIA_API_KEY || '',
    baseUrl: process.env.NVIDIA_BASE_URL || 'https://integrate.api.nvidia.com/v1',
    models: splitModels(process.env.NVIDIA_MODELS)
  },
  {
    name: 'custom',
    apiKey: process.env.AI_API_KEY || '',
    baseUrl: process.env.AI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai',
    models: splitModels(process.env.AI_MODELS || process.env.AI_MODEL)
  }
]

export const AI_PROVIDERS = PROVIDER_DEFS.filter((p) => p.apiKey && p.models.length).map((p) => ({
  ...p,
  baseUrl: p.baseUrl.replace(/\/+$/, '')
}))

export const AI_MODELS = AI_PROVIDERS.flatMap((p) =>
  p.models.map((model) => ({ model, provider: p.name, apiKey: p.apiKey, baseUrl: p.baseUrl }))
)

export const AI_MODEL_NAMES = AI_MODELS.map((m) => m.model)
export const DEFAULT_MODEL = AI_MODEL_NAMES[0] || ''

export function getModelConfig(model) {
  return AI_MODELS.find((m) => m.model === model) || null
}

// The selected model is tried first, then every other configured model as fallback.
export function getModelFallbacks(selected) {
  const chosen = getModelConfig(selected)
  if (!chosen) return AI_MODELS
  return [chosen, ...AI_MODELS.filter((m) => m.model !== chosen.model)]
}

// ---------------------------------------------------------------------------
// Auto trading (Groww). PAPER mode by default: no broker call is made unless
// AUTO_TRADE_MODE=live. Scheduled runs also require AUTO_TRADE_ENABLED=true. These are server-wide
// switches and defaults; each user then picks their own mode per strategy and their own limits.
// ---------------------------------------------------------------------------
const envNum = (name, fallback) => {
  const n = Number(process.env[name])
  return Number.isFinite(n) && process.env[name] !== '' && process.env[name] !== undefined ? n : fallback
}

// Telegram bot shared by all users. Each user can save their own chat id in Settings, and the optional
// STOCKSENSE_CHANNEL_ID is a server-wide channel that gets a post for every trade entered by anyone.
export const TELEGRAM = {
  botToken: process.env.TELEGRAM_BOT_TOKEN || '',
  channelId: process.env.STOCKSENSE_CHANNEL_ID || ''
}

// Groww login for shared market data only (the movers fallback). Each user's own trading login is
// saved, encrypted, from Settings.
export const GROWW = {
  apiKey: process.env.GROWW_API_KEY || '',
  apiSecret: process.env.GROWW_API_SECRET || '',
  // Groww only accepts calls from an IP registered with it. Vercel has no fixed IP, so when these are set
  // every Groww call goes through the relay (relay/groww-relay.cjs) running on a server with a fixed IP.
  relayUrl: (process.env.GROWW_RELAY_URL || '').trim().replace(/\/+$/, ''),
  relaySecret: process.env.GROWW_RELAY_SECRET || '',
  // Off by default: the relay must be https. Set GROWW_RELAY_ALLOW_HTTP=true to accept a plain http:// relay
  // (e.g. http://<vm-ip>:3001). Then every user's Groww access token and the relay secret cross the internet
  // unencrypted, so anyone on the network path can read them and place orders. A deliberate, risky choice.
  relayAllowHttp: process.env.GROWW_RELAY_ALLOW_HTTP === 'true'
}

export const AUTO_TRADE = {
  enabled: process.env.AUTO_TRADE_ENABLED === 'true',
  live: process.env.AUTO_TRADE_MODE === 'live',
  capitalPerTrade: envNum('AUTO_TRADE_CAPITAL', 1000), // INR per trade
  maxPositions: envNum('AUTO_TRADE_MAX_POSITIONS', 3), // trades per strategy per day
  stopLossPercent: envNum('AUTO_TRADE_SL_PERCENT', 5),
  targetPercent: envNum('AUTO_TRADE_TARGET_PERCENT', 3),
  squareOffMin: 15 * 60 + 15, // 15:15 IST: no new entries, exit everything
  entryStartMin: 9 * 60 + 30, // wait for the opening volatility to settle
  // Orders are sized so the margin Groww blocks equals capitalPerTrade, which buys more shares on
  // stocks with intraday leverage. This caps the position at capitalPerTrade x maxLeverage.
  maxLeverage: 5,
  // Intraday screener stages treated as a BUY verdict by Strategy 1.
  buyStages: (process.env.AUTO_TRADE_STAGES || 'IMMINENT,COILING').split(',').map((s) => s.trim().toUpperCase())
}
