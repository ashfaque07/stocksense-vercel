// Repository: caches NSE trading holidays (per year) so NSE isn't hit on every check.

import { redis } from './redis.js'

const key = (year) => `holidays:${year}`

// Returns { fetchedAt: ISOString, dates: ['YYYY-MM-DD', ...] } or null.
export async function readHolidays(year) {
  return (await redis().get(key(year))) || null
}

export async function writeHolidays(year, entry) {
  await redis().set(key(year), entry)
}
