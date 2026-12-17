// Groww Trade API client, one instance per user (each user trades on their own Groww account).
// Covers the access token, live prices, margin, intraday (MIS) orders and OCO (target + stop-loss)
// smart orders. Docs: https://groww.in/trade-api/docs/curl
//
// A user's login is saved encrypted, in one of two modes:
//   approval  API key + secret. Needs the key approved on Groww's API keys page every day.
//   totp      TOTP token + TOTP secret. Groww documents it as having no expiry, so no daily approval.
// Today's access token is fetched from it on first use each IST day, and ahead of the market open by the
// scheduled job (growwTokenService.js). A failed fetch is remembered and not retried for a few minutes,
// because Groww limits token requests to 150 a day.
// `growwFor(SYSTEM_USER)` uses GROWW_API_KEY / GROWW_API_SECRET from the environment instead (approval
// mode); it only serves shared market data (the movers fallback).

import { createHash } from 'node:crypto'
import { GROWW } from '../config/index.js'
import { getSetting, setSetting, deleteSetting } from '../repositories/tradeRepository.js'
import { encrypt, decrypt } from '../utils/crypto.js'
import { generateTotp, isBase32 } from '../utils/totp.js'

export const SYSTEM_USER = 'system'
export const LOGIN_MODES = ['approval', 'totp']
const BASE = 'https://api.groww.in/v1'
const BATCH = 50 // Groww allows up to 50 symbols per LTP/OHLC call
const STATUS_KEY = 'groww_token_status'
const RETRY_BACKOFF_MS = 10 * 60 * 1000

export const FILLED = ['EXECUTED', 'COMPLETED']
export const DEAD = ['REJECTED', 'FAILED', 'CANCELLED']

const istDay = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10)

// Low-level call. Returns the `payload`; throws with Groww's message when the request fails.
// With GROWW_RELAY_URL set, the request goes to the relay (which has the fixed IP Groww allows) and the
// relay passes it on to Groww unchanged. The shared secret proves to the relay that the app is the caller.
// The relay must be https: the request carries the user's Groww access token. A plain http:// relay is
// accepted only with GROWW_RELAY_ALLOW_HTTP=true (or on localhost, for testing).
function endpoint(path) {
  if (!GROWW.relayUrl) return { url: new URL(`${BASE}${path}`), extra: {} }
  let relay
  try {
    relay = new URL(GROWW.relayUrl)
  } catch {
    throw new Error('GROWW_RELAY_URL is not a valid URL.')
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(relay.hostname)
  if (relay.protocol !== 'https:' && !local && !GROWW.relayAllowHttp) {
    throw new Error('GROWW_RELAY_URL must be https:// (the relay carries Groww access tokens). To use plain http anyway, set GROWW_RELAY_ALLOW_HTTP=true.')
  }
  if (GROWW.relaySecret.length < 16) throw new Error('GROWW_RELAY_SECRET must be set (16 or more characters).')
  return { url: new URL(`${GROWW.relayUrl}/v1${path}`), extra: { 'x-relay-secret': GROWW.relaySecret } }
}

async function call(method, path, { query, body, token } = {}) {
  const { url, extra } = endpoint(path)
  for (const [k, v] of Object.entries(query || {})) url.searchParams.set(k, v)
  let res
  try {
    res = await fetch(url, {
      method,
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-API-VERSION': '1.0',
        Authorization: `Bearer ${token}`,
        ...extra
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000)
    })
  } catch (err) {
    // The URL is left out: it may hold query data, and the cause is what helps.
    throw new Error(`Could not reach ${GROWW.relayUrl ? 'the Groww relay' : 'Groww'} (${err.cause?.code || err.message}).`)
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok || data?.status === 'FAILURE') {
    const err = new Error(data?.error?.message || `Groww HTTP ${res.status}`)
    err.httpStatus = res.status
    err.code = data?.error?.code
    throw err
  }
  return data.payload ?? data
}

// ---- Credentials (per user, encrypted) ----

async function loadCredentials(userId) {
  if (userId === SYSTEM_USER) return { mode: 'approval', apiKey: GROWW.apiKey, apiSecret: GROWW.apiSecret }
  const saved = await getSetting(userId, 'groww_credentials')
  if (!saved) return {}
  const c = JSON.parse(decrypt(saved))
  // Logins saved before TOTP existed have no mode: they are API key + secret.
  return { mode: c.mode === 'totp' ? 'totp' : 'approval', apiKey: c.apiKey, apiSecret: c.apiSecret }
}

export async function hasGrowwCredentials(userId) {
  return !!(await getSetting(userId, 'groww_credentials'))
}

// What the UI may show: whether a login is saved, its mode and how today's token fetch went. Never the
// key, secret or token.
export async function getGrowwStatus(userId) {
  if (!(await hasGrowwCredentials(userId))) return { configured: false, mode: null, token: null }
  let mode = null
  try {
    mode = (await loadCredentials(userId)).mode
  } catch {
    return { configured: true, mode: null, token: { ok: false, error: 'The saved login cannot be read. Save it again.', at: null } }
  }
  const st = await getSetting(userId, STATUS_KEY)
  const token = st && st.day === istDay() ? { ok: !!st.ok, error: st.error || null, at: st.at } : null
  return { configured: true, mode, token }
}

// Saves the login, then tries to get a token so a bad key is reported straight away.
// Returns { configured, mode, token, tokenError } (tokenError is null when Groww accepted the login).
export async function saveGrowwCredentials(userId, { mode, apiKey, apiSecret }) {
  const fail = (message) => Object.assign(new Error(message), { status: 400 })
  const clean = (v) => (typeof v === 'string' ? v.trim() : '')
  const chosen = mode === undefined || mode === null || mode === '' ? 'approval' : mode
  if (!LOGIN_MODES.includes(chosen)) throw fail('Login type must be approval or totp.')
  const key = clean(apiKey)
  const secret = clean(apiSecret)
  const names = chosen === 'totp' ? ['TOTP token', 'TOTP secret'] : ['API key', 'API secret']
  if (!key || !secret) throw fail(`Enter both the Groww ${names[0]} and ${names[1]}.`)
  if (key.length > 4096 || secret.length > 512) throw fail('The value is too long.')
  if (chosen === 'totp' && !isBase32(secret)) throw fail('The TOTP secret is not valid. Copy it exactly as Groww shows it (letters A-Z and digits 2-7).')

  await setSetting(userId, 'groww_credentials', encrypt(JSON.stringify({ mode: chosen, apiKey: key, apiSecret: secret })))
  await deleteSetting(userId, 'groww_token')
  await deleteSetting(userId, STATUS_KEY)
  let tokenError = null
  try {
    await growwFor(userId).refreshToken()
  } catch (err) {
    tokenError = err.message
  }
  return { ...(await getGrowwStatus(userId)), tokenError }
}

// One token request, in the saved login's mode.
async function requestToken({ mode, apiKey, apiSecret }) {
  if (mode === 'totp') {
    return call('POST', '/token/api/access', { token: apiKey, body: { key_type: 'totp', totp: generateTotp(apiSecret) } })
  }
  const timestamp = String(Math.floor(Date.now() / 1000))
  const checksum = createHash('sha256').update(apiSecret + timestamp).digest('hex')
  return call('POST', '/token/api/access', { token: apiKey, body: { key_type: 'approval', checksum, timestamp } })
}

export function growwFor(userId) {
  // Today's token: reused all day. Fetched when there is none for today, or when forced (a 401, a new
  // login, the scheduled job). After a failed fetch the next try waits RETRY_BACKOFF_MS unless
  // `ignoreBackoff` (a new login or the scheduled job).
  async function getToken({ forceNew = false, ignoreBackoff = false } = {}) {
    const saved = await getSetting(userId, 'groww_token')
    if (!forceNew && saved) {
      const t = JSON.parse(decrypt(saved))
      if (t.day === istDay()) return t.token
    }
    if (!ignoreBackoff) {
      const st = await getSetting(userId, STATUS_KEY)
      if (st && st.ok === false && Date.now() - new Date(st.at).getTime() < RETRY_BACKOFF_MS) {
        throw new Error(st.error || 'Groww login failed a moment ago.')
      }
    }
    const creds = await loadCredentials(userId)
    if (!creds.apiKey || !creds.apiSecret) {
      throw new Error(userId === SYSTEM_USER ? 'Set GROWW_API_KEY and GROWW_API_SECRET.' : 'Save your Groww login in Settings.')
    }
    const record = (ok, error) =>
      setSetting(userId, STATUS_KEY, { ok, error: error || null, at: new Date().toISOString(), day: istDay() }).catch(() => {})
    try {
      const data = await requestToken(creds)
      if (!data?.token) throw new Error('Groww did not return an access token.')
      await setSetting(userId, 'groww_token', encrypt(JSON.stringify({ token: data.token, day: istDay() })))
      await record(true)
      return data.token
    } catch (err) {
      await record(false, err.message)
      throw err
    }
  }

  // Authenticated call; a rejected token (401) is renewed once and the call retried.
  async function request(method, path, opts = {}) {
    try {
      return await call(method, path, { ...opts, token: await getToken() })
    } catch (err) {
      if (err.httpStatus !== 401) throw err
      return call(method, path, { ...opts, token: await getToken({ forceNew: true }) })
    }
  }

  // ---- Market data ----

  const live = (kind, symbols) =>
    request('GET', `/live-data/${kind}`, { query: { segment: 'CASH', exchange_symbols: symbols.map((s) => `NSE_${s}`).join(',') } })

  // Groww may return OHLC as an object or as a "{open: 1,high: 2,...}" string.
  function parseOhlc(raw) {
    if (!raw) return null
    if (typeof raw === 'object') return raw
    const out = {}
    for (const m of String(raw).matchAll(/(open|high|low|close)\s*:\s*([\d.]+)/g)) out[m[1]] = Number(m[2])
    return out.close ? out : null
  }

  async function batched(symbols, kind, pick) {
    const out = new Map()
    for (let i = 0; i < symbols.length; i += BATCH) {
      const batch = symbols.slice(i, i + BATCH)
      const data = await live(kind, batch)
      for (const s of batch) {
        const v = pick(data?.[`NSE_${s}`])
        if (v) out.set(s, v)
      }
    }
    return out
  }

  // Map(symbol -> last traded price).
  const getLtp = (symbols) => batched(symbols, 'ltp', (v) => (Number(v) > 0 ? Number(v) : null))

  return {
    // A new login or the scheduled job: always try, whatever failed before.
    refreshToken: () => getToken({ forceNew: true, ignoreBackoff: true }),
    // A valid token for today, fetched if missing. `ignoreBackoff` is for the scheduled job.
    ensureToken: (opts) => getToken(opts),
    async hasTokenToday() {
      const saved = await getSetting(userId, 'groww_token')
      return !!saved && JSON.parse(decrypt(saved)).day === istDay()
    },
    getLtp,

    // Map(symbol -> { open, high, low, close }).
    getOhlc: (symbols) => batched(symbols, 'ohlc', parseOhlc),

    async getLastPrice(symbol) {
      return (await getLtp([symbol])).get(symbol) ?? null
    },

    // Full quote (price, OHLC, circuits, VWAP, volume, market cap, day change).
    async getQuote(symbol) {
      const q = await request('GET', '/live-data/quote', { query: { exchange: 'NSE', segment: 'CASH', trading_symbol: symbol } })
      return { ...q, ohlc: parseOhlc(q?.ohlc) }
    },

    // Cash Groww blocks for one share bought intraday (MIS): lower than the price when the stock has
    // leverage. Null when it cannot be read.
    async getMisMarginPerShare(symbol, price) {
      const data = await request('POST', '/margins/detail/orders', {
        query: { segment: 'CASH' },
        body: [{ trading_symbol: symbol, transaction_type: 'BUY', quantity: 1, price, order_type: 'LIMIT', product: 'MIS', exchange: 'NSE' }]
      })
      const m = Number(data?.cash_mis_margin_required)
      return m > 0 ? m : null
    },

    // ---- Orders ----

    // Place an intraday (MIS) market order. Returns the Groww order id.
    async placeMarketOrder({ symbol, qty, side, ref }) {
      const data = await request('POST', '/order/create', {
        body: {
          trading_symbol: symbol,
          quantity: qty,
          validity: 'DAY',
          exchange: 'NSE',
          segment: 'CASH',
          product: 'MIS',
          order_type: 'MARKET',
          transaction_type: side,
          order_reference_id: ref
        }
      })
      if (!data?.groww_order_id) throw new Error('Groww did not return an order id.')
      return data.groww_order_id
    },

    async getOrder(orderId) {
      return toOrder(await request('GET', `/order/detail/${encodeURIComponent(orderId)}`, { query: { segment: 'CASH' } }))
    },

    // The order placed with `ref`, or null when none exists.
    async getOrderByRef(ref) {
      try {
        const o = await request('GET', `/order/status/reference/${encodeURIComponent(ref)}`, { query: { segment: 'CASH' } })
        if (!o?.groww_order_id) return null
        return toOrder(await request('GET', `/order/detail/${encodeURIComponent(o.groww_order_id)}`, { query: { segment: 'CASH' } }))
      } catch (err) {
        if (err.code === 'GA004' || /not exist|not found/i.test(err.message)) return null
        throw err
      }
    },

    async cancelOrder(orderId) {
      await request('POST', '/order/cancel', { body: { segment: 'CASH', groww_order_id: orderId } })
    },

    // What SELL orders for `symbol` executed today: { qty, avgPrice } or null.
    async getSellFill(symbol) {
      let qty = 0
      let value = 0
      for (let page = 0; page < 5; page++) {
        const data = await request('GET', '/order/list', { query: { segment: 'CASH', page: String(page), page_size: '100' } })
        const list = data?.order_list || []
        for (const o of list) {
          if (o.trading_symbol === symbol && String(o.transaction_type).toUpperCase() === 'SELL' && Number(o.filled_quantity) > 0) {
            qty += Number(o.filled_quantity)
            value += Number(o.filled_quantity) * Number(o.average_fill_price)
          }
        }
        if (list.length < 100) break
      }
      return qty ? { qty, avgPrice: value / qty } : null
    },

    // ---- OCO: target + stop-loss resting at the broker; when one fills the other is cancelled ----

    // Returns the smart order id. `qty` must not exceed the open position.
    async createOco({ symbol, qty, target, stopLoss, ref }) {
      const data = await request('POST', '/order-advance/create', {
        body: {
          reference_id: ref,
          smart_order_type: 'OCO',
          segment: 'CASH',
          trading_symbol: symbol,
          quantity: qty,
          net_position_quantity: qty,
          transaction_type: 'SELL',
          target: { trigger_price: target.toFixed(2), order_type: 'LIMIT', price: target.toFixed(2) },
          stop_loss: { trigger_price: stopLoss.toFixed(2), order_type: 'SL_M', price: null },
          product_type: 'MIS',
          exchange: 'NSE',
          duration: 'DAY'
        }
      })
      if (!data?.smart_order_id) throw new Error('Groww did not return an OCO id.')
      return data.smart_order_id
    },

    // ACTIVE while resting; COMPLETED/TRIGGERED once a leg filled; CANCELLED/EXPIRED/FAILED otherwise.
    async getOcoStatus(id) {
      const o = await request('GET', `/order-advance/status/CASH/OCO/internal/${encodeURIComponent(id)}`)
      return String(o?.status || '').toUpperCase()
    },

    async cancelOco(id) {
      await request('POST', `/order-advance/cancel/CASH/OCO/${encodeURIComponent(id)}`)
    }
  }
}

const toOrder = (o) => ({
  orderId: o.groww_order_id,
  status: String(o.order_status || '').toUpperCase(),
  filledQty: Number(o.filled_quantity) || 0,
  avgPrice: Number(o.average_fill_price) || null,
  message: o.remark || ''
})

// Reference ids must be 8-20 alphanumeric characters. Derived from the trade id, so a trade's
// order can be looked up again if the run dies after placing it.
export const orderRef = (tradeId, side) =>
  `ss${side === 'BUY' ? 'b' : 's'}${createHash('sha1').update(tradeId).digest('hex').slice(0, 15)}`
