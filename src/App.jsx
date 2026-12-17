import Header from './components/Header.jsx'
import Sidebar from './components/Sidebar.jsx'
import TrendingStocks from './components/TrendingStocks.jsx'
import IntradayStocks from './components/IntradayStocks.jsx'
import AutoTrading from './components/AutoTrading.jsx'
import Settings from './components/Settings.jsx'
import { useTheme } from './hooks/useTheme.js'
import { useState, useEffect } from 'react'

const DEFAULT_VIEW = 'trending'
const VIEWS = ['trending', 'intraday', 'trading', 'settings']

export default function App() {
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
    try {
      localStorage.setItem('view', view)
    } catch {
      // ignore storage errors
    }
  }, [view])

  return (
    <div className="app-shell">
      <Sidebar
        view={view}
        onSelect={setView}
        open={navOpen}
        onOpen={() => setNavOpen(true)}
        onClose={() => setNavOpen(false)}
      />

      <div className="app">
        <Header view={view} theme={theme} onToggleTheme={toggle} onOpenNav={() => setNavOpen(true)} />

        {view === 'intraday' ? (
          <IntradayStocks />
        ) : view === 'trading' ? (
          <AutoTrading />
        ) : view === 'settings' ? (
          <Settings />
        ) : (
          <TrendingStocks />
        )}
      </div>
    </div>
  )
}
