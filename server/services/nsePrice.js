// Live last traded prices from NSE's quote endpoint. Used by auto trading for entries, exits and open P&L,
// so prices do not depend on Groww's market-data permission. Orders and margins still go through Groww.

import { NSE_BASE, NSE_PATHS } from '../config/index.js'
import { fetchNseJson } from './nseClient.js'

const CONCURRENCY = 6

async function quote(symbol) {
  const json = await fetchNseJson(`${NSE_BASE}${NSE_PATHS.equityInfo}${encodeURIComponent(symbol)}`)
  const r = json?.equityResponse?.[0] || {}
  const price = Number(r.orderBook?.lastPrice ?? r.tradeInfo?.lastPrice)
  return Number.isFinite(price) && price > 0 ? price : null
}

// Map(symbol -> last traded price). A symbol that fails is left out; the others still come back.
export async function getNseLtp(symbols) {
  const list = [...new Set(symbols)]
  const out = new Map()
  for (let i = 0; i < list.length; i += CONCURRENCY) {
    const batch = list.slice(i, i + CONCURRENCY)
    const prices = await Promise.all(
      batch.map((s) =>
        quote(s).catch((err) => {
          console.error(`[nse-price] ${s} failed:`, err?.message)
          return null
        })
      )
    )
    batch.forEach((s, j) => prices[j] && out.set(s, prices[j]))
  }
  return out
}

export async function getNseLastPrice(symbol) {
  return (await getNseLtp([symbol])).get(symbol) ?? null
}
