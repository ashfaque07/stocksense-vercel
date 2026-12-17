// Auto-trading API client. Requests carry the sign-in session cookie automatically.

export async function call(path, options = {}) {
  const res = await fetch(path, {
    cache: 'no-store',
    ...options,
    headers: { 'Content-Type': 'application/json' }
  })
  const data = await res.json().catch(() => ({}))
  if (res.status === 401) {
    // Session expired or removed: App listens for this and shows the sign-in page.
    window.dispatchEvent(new Event('auth-expired'))
  }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`)
  return data
}

export const post = (path, body) => call(path, { method: 'POST', body: JSON.stringify(body ?? {}) })

export const fetchTrades = () => call('/api/trades')

export const runTradeCycle = () => post('/api/trade-run')

export const saveStrategyMode = (strategy, mode) => post('/api/trade-mode', { strategy, mode })

export const saveAlertSettings = (patch) => post('/api/trade-alerts', patch)

export const saveTradeConfig = (config) => post('/api/trade-config', config)

export const saveGrowwCredentials = (credentials) => post('/api/trade-credentials', credentials)
