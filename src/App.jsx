import Header from './components/Header.jsx'
import Sidebar from './components/Sidebar.jsx'
import TrendingStocks from './components/TrendingStocks.jsx'
import IntradayStocks from './components/IntradayStocks.jsx'
import AutoTrading from './components/AutoTrading.jsx'
import Settings from './components/Settings.jsx'
import Admin from './components/Admin.jsx'
import Login from './components/Login.jsx'
import { useTheme } from './hooks/useTheme.js'
import { fetchMe, logout } from './services/authApi.js'
import { isMockEnabled } from './mocks/flag.js'
import { useState, useEffect } from 'react'

const DEFAULT_VIEW = 'trending'
const VIEWS = ['trending', 'intraday', 'trading', 'settings', 'admin']

export default function App() {
  // undefined = checking the session, null = signed out, object = signed-in user.
  const [user, setUser] = useState(undefined)
  const [view, setView] = useState(() => {
    try {
      const saved = localStorage.getItem('view')
      return VIEWS.includes(saved) ? saved : DEFAULT_VIEW
    } catch {
      return DEFAULT_VIEW
    }
  })
  const { theme, toggle } = useTheme()
  const [navOpen, setNavOpen] = useState(false)

  useEffect(() => {
    // Demo mode (?mock=1) has no server, so skip sign-in.
    if (isMockEnabled()) {
      setUser({ email: 'demo@example.com' })
      return
    }
    fetchMe().then(setUser).catch(() => setUser(null))
  }, [])

  // A request that comes back 401 (session expired or removed) returns to the sign-in page.
  useEffect(() => {
    const expired = () => setUser(null)
    window.addEventListener('auth-expired', expired)
    return () => window.removeEventListener('auth-expired', expired)
  }, [])

  useEffect(() => {
    try {
      localStorage.setItem('view', view)
    } catch {
      // ignore storage errors
    }
  }, [view])

  const signOut = async () => {
    try {
      await logout()
    } catch {
      // the cookie is cleared server side; even if this fails the user is shown signed out
    }
    setUser(null)
  }

  if (user === undefined) return <p className="info">Loading…</p>
  if (!user) return <Login onSignedIn={setUser} />

  // The Admin page is only reachable by admins (the server enforces this too).
  const page = view === 'admin' && !user.isAdmin ? DEFAULT_VIEW : view

  return (
    <div className="app-shell">
      <Sidebar
        view={page}
        onSelect={setView}
        isAdmin={!!user.isAdmin}
        open={navOpen}
        onOpen={() => setNavOpen(true)}
        onClose={() => setNavOpen(false)}
      />

      <div className="app">
        <Header view={page} theme={theme} onToggleTheme={toggle} onOpenNav={() => setNavOpen(true)} />

        {page === 'intraday' ? (
          <IntradayStocks />
        ) : page === 'trading' ? (
          <AutoTrading />
        ) : page === 'settings' ? (
          <Settings user={user} onLogout={signOut} />
        ) : page === 'admin' ? (
          <Admin me={user} />
        ) : (
          <TrendingStocks />
        )}
      </div>
    </div>
  )
}
