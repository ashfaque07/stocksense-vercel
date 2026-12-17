// App header: title and controls.

import { ICONS } from '../constants/ui.js'
import ModelSelector from './ModelSelector.jsx'

const HEADINGS = {
  trending: {
    title: 'Trending Stocks',
    logo: ICONS.trending,
    subtitle: 'Live NSE gainers & losers.'
  },
  intraday: {
    title: 'Intraday Stocks',
    logo: ICONS.intraday,
    subtitle: 'Stocks suited for same-day intraday trading.'
  },
  trading: {
    title: 'Auto Trading',
    logo: ICONS.trading,
    subtitle: 'Automated intraday trades on Groww (paper mode by default).'
  },
  settings: {
    title: 'Settings',
    logo: ICONS.settings,
    subtitle: 'Groww login, trade limits, alerts, and Off / Paper / Live for each strategy.'
  },
  admin: {
    title: 'Admin',
    logo: ICONS.admin,
    subtitle: 'Who can sign up, and each user\'s status, trading and access.'
  }
}

export default function Header({ view = 'trending', theme, onToggleTheme, onOpenNav }) {
  const heading = HEADINGS[view] || HEADINGS.trending

  return (
    <header>
      <div className="header-actions">
        <button className="nav-toggle" onClick={onOpenNav} aria-label="Open navigation">
          {ICONS.menu}
        </button>
        <ModelSelector />
        <button
          className="theme-toggle"
          onClick={onToggleTheme}
          title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          aria-label="Toggle color theme"
        >
          {theme === 'dark' ? ICONS.light : ICONS.dark}
        </button>
      </div>
      <h1>
        <span className="logo">{heading.logo}</span> <span className="title-text">{heading.title}</span>
      </h1>
      <p className="subtitle">{heading.subtitle}</p>
    </header>
  )
}
