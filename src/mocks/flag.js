// Local-testing switch for the dummy API (see mockApi.js).
//   Enable:  open the app with ?mock=1   (remembered for the browser session)
//   Disable: open the app with ?mock=0
//   Always:  set VITE_MOCK=1 in .env.local

const KEY = 'stocksense-mock'

export function isMockEnabled() {
  if (typeof window === 'undefined') return false
  try {
    const param = new URLSearchParams(window.location.search).get('mock')
    if (param === '1') sessionStorage.setItem(KEY, '1')
    if (param === '0') sessionStorage.removeItem(KEY)
    return sessionStorage.getItem(KEY) === '1' || import.meta.env.VITE_MOCK === '1'
  } catch {
    return false
  }
}

// Simulated API latency in ms (default 2000 so loading skeletons are visible).
//   Change: open the app with ?mockDelay=500 (remembered for the browser session)
const DELAY_KEY = 'stocksense-mock-delay'
const DEFAULT_DELAY = 2000

export function getMockDelay() {
  try {
    const param = new URLSearchParams(window.location.search).get('mockDelay')
    if (param !== null && Number.isFinite(Number(param)) && Number(param) >= 0) {
      sessionStorage.setItem(DELAY_KEY, String(Math.round(Number(param))))
    }
    const stored = Number(sessionStorage.getItem(DELAY_KEY))
    return sessionStorage.getItem(DELAY_KEY) !== null && Number.isFinite(stored) ? stored : DEFAULT_DELAY
  } catch {
    return DEFAULT_DELAY
  }
}
