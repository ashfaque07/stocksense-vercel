// Navigation: desktop sidebar, mobile drawer, bottom bar and More menu.

import { useEffect, useState } from 'react'
import { ICONS } from '../constants/ui.js'

const NAV_ITEMS = [
  { id: 'trending', label: 'Trending', icon: ICONS.trending },
  { id: 'intraday', label: 'Intraday Stocks', icon: ICONS.intraday },
  { id: 'trading', label: 'Auto Trading', icon: ICONS.trading },
  { id: 'settings', label: 'Settings', icon: ICONS.settings },
]

const ADMIN_ITEM = { id: 'admin', label: 'Admin', icon: ICONS.admin }

const MORE_ITEMS = []

export default function Sidebar({ view, onSelect, open = false, onClose, isAdmin = false }) {
  const navItems = isAdmin ? [...NAV_ITEMS, ADMIN_ITEM] : NAV_ITEMS
  const [moreOpen, setMoreOpen] = useState(false)
  const sheetOpen = open || moreOpen

  const dismiss = () => {
    setMoreOpen(false)
    onClose?.()
  }

  // Lock page scroll while an overlay is open; Escape closes it.
  useEffect(() => {
    document.body.classList.toggle('no-scroll', sheetOpen)
    if (!sheetOpen) return undefined
    const onKey = (e) => {
      if (e.key === 'Escape') {
        setMoreOpen(false)
        onClose?.()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.classList.remove('no-scroll')
      window.removeEventListener('keydown', onKey)
    }
  }, [sheetOpen, onClose])

  const select = (id) => {
    onSelect(id)
    dismiss()
  }

  const renderItem = (item) => (
    <button
      key={item.id}
      className={`nav-item ${view === item.id ? 'active' : ''}`}
      aria-current={view === item.id ? 'page' : undefined}
      title={item.label}
      onClick={() => select(item.id)}
    >
      <span className="nav-item-icon" aria-hidden="true">{item.icon}</span>
      <span className="nav-item-label">{item.label}</span>
    </button>
  )

  const moreActive = MORE_ITEMS.some((item) => item.id === view)

  return (
    <>
      {sheetOpen && <div className="sidebar-overlay" onClick={dismiss} />}

      <aside className={`sidebar ${open ? 'open' : ''}`}>
        <div className="sidebar-head">
          <span className="sidebar-brand">
            <img className="logo logo-img" src={ICONS.favicon} alt="" /> StockSense
          </span>
          <button className="sidebar-close" onClick={onClose} aria-label="Close navigation">
            {ICONS.close}
          </button>
        </div>
        <nav className="sidebar-nav" aria-label="Primary">
          {navItems.map(renderItem)}
        </nav>
      </aside>

      {moreOpen && (
        <div className="more-sheet" role="dialog" aria-label="More pages">
          {MORE_ITEMS.map(renderItem)}
        </div>
      )}

      <nav className="bottom-nav" aria-label="Primary mobile">
        {navItems.map((item) => (
          <button
            key={item.id}
            className={`bottom-nav-item ${view === item.id ? 'active' : ''}`}
            aria-current={view === item.id ? 'page' : undefined}
            onClick={() => select(item.id)}
          >
            <span className="bottom-nav-icon" aria-hidden="true">{item.icon}</span>
            <span className="bottom-nav-label">{item.label}</span>
          </button>
        ))}
      </nav>
    </>
  )
}
