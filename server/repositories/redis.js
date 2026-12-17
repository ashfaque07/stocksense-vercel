// Shared Upstash Redis client (REST based, so it works from short-lived Vercel functions).
// Env vars come from the Vercel Upstash integration (KV_REST_API_*) or a manual setup (UPSTASH_*).

import { Redis } from '@upstash/redis'

let client = null

export function redis() {
  if (!client) {
    const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL
    const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN
    if (!url || !token) throw new Error('Redis is not configured. Set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN.')
    client = new Redis({ url, token })
  }
  return client
}
