// Repository: the daily trending-stocks snapshot (one per type: gainers / losers).

import { redis } from './redis.js'

const key = (type) => `trending:${type}`

export async function readSnapshot(type) {
  try {
    return (await redis().get(key(type))) || null
  } catch (err) {
    console.error(`[trending] snapshot read failed for ${type}:`, err?.message)
    return null
  }
}

export async function writeSnapshot(type, snapshot) {
  await redis().set(key(type), snapshot)
}
