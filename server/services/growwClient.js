// Groww Trade API client: access token, live prices, margin, intraday (MIS) orders and OCO
// (target + stop-loss) smart orders. Docs: https://groww.in/trade-api/docs/curl

import { createHash } from 'node:crypto'
import { GROWW } from '../config/index.js'
import { getSetting, setSetting } from '../repositories/tradeRepository.js'

const BASE = 'https://api.groww.in/v1'
const TOKEN_KEY = 'groww_token'
const BATCH = 50 // Groww allows up to 50 symbols per LTP/OHLC call

export const FILLED = ['EXECUTED', 'COMPLETED']
export const DEAD = ['REJECTED', 'FAILED', 'CANCELLED']

const istDay = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10)

// Low-level call. Returns the `payload`; throws with Groww's message when the request fails.
async function call(method, path, { query, body, token } = {}) {
  const url = new URL(`${BASE}${path}`)
  for (const [k, v] of Object.entries(query || {})) url.searchParams.set(k, v)
  const res = await fetch(url, {
    method,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-API-VERSION': '1.0',
      Authorization: `Bearer ${token}`
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000)
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || data?.status === 'FAILURE') {
    const err = new Error(data?.error?.message || `Groww HTTP ${res.status}`)
    err.httpStatus = res.status
    err.code = data?.error?.code
    throw err
  }
  return data.payload ?? data
}

// Today's access token from the API key + secret (the key needs its daily approval on Groww).
// Generated once per IST day and reused.
async function getToken(forceNew = false) {
  const saved = await getSetting(TOKEN_KEY)
  if (!forceNew && saved?.day === istDay() && saved.token) return saved.token
  if (!GROWW.apiKey || !GROWW.apiSecret) throw new Error('Set GROWW_API_KEY and GROWW_API_SECRET.')
  const timestamp = String(Math.floor(Date.now() / 1000))
  const checksum = createHash('sha256').update(GROWW.apiSecret + timestamp).digest('hex')
  const data = await call('POST', '/token/api/access', {
    token: GROWW.apiKey,
    body: { key_type: 'approval', checksum, timestamp }
  })
  if (!data?.token) throw new Error('Groww did not return an access token.')
  await setSetting(TOKEN_KEY, { token: data.token, day: istDay() })
  return data.token
}

// Authenticated call; a rejected token (401) is renewed once and the call retried.
async function request(method, path, opts = {}) {
  try {
    return await call(method, path, { ...opts, token: await getToken() })
  } catch (err) {
    if (err.httpStatus !== 401) throw err
    return call(method, path, { ...opts, token: await getToken(true) })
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
export const getLtp = (symbols) => batched(symbols, 'ltp', (v) => (Number(v) > 0 ? Number(v) : null))

// Map(symbol -> { open, high, low, close }).
export const getOhlc = (symbols) => batched(symbols, 'ohlc', parseOhlc)

export async function getLastPrice(symbol) {
  return (await getLtp([symbol])).get(symbol) ?? null
}

// Full quote (price, OHLC, circuits, VWAP, volume, market cap, day change).
export async function getQuote(symbol) {
  const q = await request('GET', '/live-data/quote', { query: { exchange: 'NSE', segment: 'CASH', trading_symbol: symbol } })
  return { ...q, ohlc: parseOhlc(q?.ohlc) }
}

// Cash Groww blocks for one share bought intraday (MIS): lower than the price when the stock has
// leverage. Null when it cannot be read.
export async function getMisMarginPerShare(symbol, price) {
  const data = await request('POST', '/margins/detail/orders', {
    query: { segment: 'CASH' },
    body: [
      { trading_symbol: symbol, transaction_type: 'BUY', quantity: 1, price, order_type: 'LIMIT', product: 'MIS', exchange: 'NSE' }
    ]
  })
  const m = Number(data?.cash_mis_margin_required)
  return m > 0 ? m : null
}

// ---- Orders ----

// Reference ids must be 8-20 alphanumeric characters. Derived from the trade id, so a trade's
// order can be looked up again if the run dies after placing it.
export const orderRef = (tradeId, side) => `ss${side === 'BUY' ? 'b' : 's'}${createHash('sha1').update(tradeId).digest('hex').slice(0, 15)}`

// Place an intraday (MIS) market order. Returns the Groww order id.
export async function placeMarketOrder({ symbol, qty, side, ref }) {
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
}

const toOrder = (o) => ({
  orderId: o.groww_order_id,
  status: String(o.order_status || '').toUpperCase(),
  filledQty: Number(o.filled_quantity) || 0,
  avgPrice: Number(o.average_fill_price) || null,
  message: o.remark || ''
})

export async function getOrder(orderId) {
  return toOrder(await request('GET', `/order/detail/${encodeURIComponent(orderId)}`, { query: { segment: 'CASH' } }))
}

// The order placed with `ref`, or null when none exists.
export async function getOrderByRef(ref) {
  try {
    const o = await request('GET', `/order/status/reference/${encodeURIComponent(ref)}`, { query: { segment: 'CASH' } })
    return o?.groww_order_id ? await getOrder(o.groww_order_id) : null
  } catch (err) {
    if (err.code === 'GA004' || /not exist|not found/i.test(err.message)) return null
    throw err
  }
}

export async function cancelOrder(orderId) {
  await request('POST', '/order/cancel', { body: { segment: 'CASH', groww_order_id: orderId } })
}

// What a SELL of `symbol` actually executed today: { qty, avgPrice } or null.
export async function getSellFill(symbol) {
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
}

// ---- OCO: target + stop-loss resting at the broker; when one fills the other is cancelled ----

const price2 = (p) => p.toFixed(2)

// Returns the smart order id. `qty` must not exceed the open position.
export async function createOco({ symbol, qty, target, stopLoss, ref }) {
  const data = await request('POST', '/order-advance/create', {
    body: {
      reference_id: ref,
      smart_order_type: 'OCO',
      segment: 'CASH',
      trading_symbol: symbol,
      quantity: qty,
      net_position_quantity: qty,
      transaction_type: 'SELL',
      target: { trigger_price: price2(target), order_type: 'LIMIT', price: price2(target) },
      stop_loss: { trigger_price: price2(stopLoss), order_type: 'SL_M', price: null },
      product_type: 'MIS',
      exchange: 'NSE',
      duration: 'DAY'
    }
  })
  if (!data?.smart_order_id) throw new Error('Groww did not return an OCO id.')
  return data.smart_order_id
}

// ACTIVE while resting; COMPLETED/TRIGGERED once a leg filled; CANCELLED/EXPIRED/FAILED otherwise.
export async function getOcoStatus(id) {
  const o = await request('GET', `/order-advance/status/CASH/OCO/internal/${encodeURIComponent(id)}`)
  return String(o?.status || '').toUpperCase()
}

export async function cancelOco(id) {
  await request('POST', `/order-advance/cancel/CASH/OCO/${encodeURIComponent(id)}`)
}
