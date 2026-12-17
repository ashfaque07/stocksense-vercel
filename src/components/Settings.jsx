// Settings: account, Groww login, trade limits, Telegram alerts and the Off / Paper / Live choice
// for each strategy. Everything here belongs to the signed-in user.

import { useCallback, useEffect, useState } from 'react'
import { fetchTrades, saveStrategyMode, saveTradeConfig, saveAlertSettings, saveGrowwCredentials } from '../services/tradeApi.js'
import { isMockEnabled } from '../mocks/flag.js'
import { STRATEGIES } from '../strategies/index.js'
import { ICONS } from '../constants/ui.js'
import SegmentedControl from './common/SegmentedControl.jsx'
import Toast from './common/Toast.jsx'

// Same ranges the server enforces, so mistakes are caught before saving.
const LIMIT_FIELDS = [
  { key: 'capitalPerTrade', label: 'Trade price (₹)', hint: 'Spent on each trade', min: 100, max: 100000, step: 100 },
  { key: 'maxPositions', label: 'Trades per day', hint: 'Per strategy', min: 1, max: 20, step: 1, integer: true },
  { key: 'stopLossPercent', label: 'Stop loss (%)', hint: 'Below the entry price', min: 0.5, max: 20, step: 0.5 },
  { key: 'targetPercent', label: 'Target (%)', hint: 'Above the entry price', min: 0.5, max: 50, step: 0.5 }
]
const toDraft = (cfg) => Object.fromEntries(LIMIT_FIELDS.map((f) => [f.key, cfg?.[f.key] == null ? '' : String(cfg[f.key])]))

export default function Settings({ user, onLogout }) {
  const [status, setStatus] = useState(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState(null)
  const [loadError, setLoadError] = useState('')
  const [limits, setLimits] = useState(() => toDraft(null))
  const [groww, setGroww] = useState({ mode: 'totp', apiKey: '', apiSecret: '' })
  const [chatDraft, setChatDraft] = useState('')

  const notify = (text, tone = 'success') => setNotice({ id: Date.now(), text, tone })
  const closeNotice = useCallback(() => setNotice(null), [])

  const load = useCallback(async () => {
    setLoadError('')
    try {
      setStatus(await fetchTrades())
    } catch (err) {
      setStatus(null)
      setLoadError(err.message)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  // Fill the boxes from the server's values whenever they load or change.
  useEffect(() => {
    if (status?.config) setLimits(toDraft(status.config))
  }, [status?.config])
  useEffect(() => {
    setChatDraft(status?.alerts?.chatId || '')
  }, [status?.alerts?.chatId])

  const limitProblem = (() => {
    for (const f of LIMIT_FIELDS) {
      const raw = limits[f.key]
      const v = Number(raw)
      if (raw === '' || !Number.isFinite(v)) return `${f.label} is required.`
      if (v < f.min || v > f.max) return `${f.label} must be between ${f.min} and ${f.max}.`
      if (f.integer && !Number.isInteger(v)) return `${f.label} must be a whole number.`
    }
    return ''
  })()
  const limitsChanged = !!status?.config && LIMIT_FIELDS.some((f) => Number(limits[f.key]) !== Number(status.config[f.key]))

  const act = async (fn, okText) => {
    setBusy(true)
    try {
      const out = await fn()
      notify(okText)
      return out
    } catch (err) {
      notify(err.message, 'error')
      return null
    } finally {
      setBusy(false)
    }
  }

  const saveLimits = async () => {
    if (limitProblem) return notify(limitProblem, 'error')
    if (liveEnabled && !window.confirm('Change the trade limits? They apply to new entries, including live orders.')) return
    const payload = Object.fromEntries(LIMIT_FIELDS.map((f) => [f.key, Number(limits[f.key])]))
    const out = await act(() => saveTradeConfig(payload), 'Trade limits saved. They apply to new entries.')
    if (out?.config) setStatus((s) => ({ ...s, config: { ...s?.config, ...out.config } }))
  }

  const saveGrowwLogin = async () => {
    const out = await act(() => saveGrowwCredentials(groww), 'Groww login saved.')
    if (!out) return
    setGroww((g) => ({ mode: g.mode, apiKey: '', apiSecret: '' }))
    setStatus((s) => ({ ...s, growwCredentials: out.growwCredentials }))
    if (out.growwCredentials?.tokenError) {
      notify(`Saved, but Groww did not accept it yet: ${out.growwCredentials.tokenError}`, 'error')
    }
  }

  const changeMode = async (strategy, mode) => {
    const previous = status?.strategyModes?.[strategy.id] || 'paper'
    if (previous === mode) return
    if (mode === 'live' && !window.confirm(`Switch ${strategy.name} to LIVE? It will place real orders on your Groww account.`)) return

    // Show the choice immediately; roll back if the server rejects it.
    const setLocal = (value) =>
      setStatus((s) => ({ ...s, strategyModes: { ...s?.strategyModes, [strategy.id]: value } }))
    setLocal(mode)
    try {
      await saveStrategyMode(strategy.id, mode)
      notify(`${strategy.name} set to ${mode}.`)
    } catch (err) {
      setLocal(previous)
      notify(err.message, 'error')
    }
  }

  const liveEnabled = !!status?.liveEnabled
  const alerts = status?.alerts
  const growwSaved = !!status?.growwCredentials?.configured
  const growwToken = status?.growwCredentials?.token // { ok, error, at } for today, or null
  const totp = groww.mode === 'totp'
  const growwFields = totp ? [['apiKey', 'TOTP token'], ['apiSecret', 'TOTP secret']] : [['apiKey', 'API key'], ['apiSecret', 'API secret']]

  // Applies a patch to the alert settings; rolls back if the server rejects it.
  const changeAlerts = async (patch, okText) => {
    const previous = status?.alerts
    setStatus((s) => ({
      ...s,
      alerts: { ...s?.alerts, ...patch, strategies: { ...s?.alerts?.strategies, ...patch.strategies } }
    }))
    try {
      const out = await saveAlertSettings(patch)
      setStatus((s) => ({ ...s, alerts: out.alerts }))
      notify(okText)
    } catch (err) {
      setStatus((s) => ({ ...s, alerts: previous }))
      notify(err.message, 'error')
    }
  }

  const loaded = !!status && !loadError
  const unlocked = loaded || isMockEnabled()

  return (
    <section className="at">
      {isMockEnabled() && (
        <p className="set-warn" role="note">
          <span aria-hidden="true">{ICONS.warning}</span> Demo mode is on: no real server is used and nothing is saved.
          Open the app with ?mock=0 to turn it off.
        </p>
      )}
      <div className="at-chips">
        <span className={`at-chip ${loaded ? 'on' : ''}`}>
          <i className="at-dot" /> {loaded ? 'Server live' : 'Not connected'}
        </span>
        {loaded && (
          <span className={`at-chip ${liveEnabled ? 'live' : ''}`}>{liveEnabled ? 'Live trading on' : 'Paper only'}</span>
        )}
        {loaded && <span className={`at-chip ${growwSaved ? 'on' : ''}`}>{growwSaved ? 'Groww login saved' : 'No Groww login'}</span>}
      </div>

      {loadError && <p className="error">{loadError}</p>}

      <div className="set-grid">
      <div className="at-card">
        <h3 className="set-card-title">
          <span aria-hidden="true">{ICONS.access}</span> Account
        </h3>
        <div className="at-token">
          <h4>Signed in as</h4>
          <div className="at-token-row">
            <input className="at-input" value={user?.email || ''} aria-label="Signed in as" readOnly />
            <button className="at-btn" onClick={onLogout}>
              Sign out
            </button>
          </div>
        </div>
        <div className="at-token">
          <h4>Groww login</h4>
          <SegmentedControl
            id="groww-login-type"
            label="Groww login type"
            options={[
              { value: 'totp', label: 'TOTP (automatic)', disabled: !unlocked || busy },
              { value: 'approval', label: 'API key (daily approval)', disabled: !unlocked || busy }
            ]}
            value={groww.mode}
            onChange={(m) => setGroww({ mode: m, apiKey: '', apiSecret: '' })}
          />
          {growwSaved && (
            <p className="set-sub">
              Saved: {status.growwCredentials.mode === 'totp' ? 'TOTP' : 'API key'} login.{' '}
              {growwToken ? (growwToken.ok ? 'Today\'s token was fetched.' : `Today's token failed: ${growwToken.error}`) : 'Token not fetched yet today.'}
            </p>
          )}
          {growwFields.map(([key, label]) => (
            <div key={key} className="at-token-row">
              <input
                id={`settings-groww-${key}`}
                className="at-input"
                type="password"
                autoComplete="off"
                placeholder={growwSaved ? `${label} saved. Enter a new one to replace` : `Groww ${label}`}
                aria-label={`Groww ${label}`}
                value={groww[key]}
                disabled={!unlocked || busy}
                onChange={(e) => setGroww((g) => ({ ...g, [key]: e.target.value }))}
              />
            </div>
          ))}
          <div className="at-token-row">
            <button
              className="at-btn at-btn-primary"
              onClick={saveGrowwLogin}
              disabled={busy || !unlocked || !groww.apiKey || !groww.apiSecret}
            >
              Save Groww login
            </button>
          </div>
          <small>
            {totp
              ? 'On groww.in/trade-api/api-keys use "Generate TOTP token" and copy the token and the secret (not the 6-digit code). The app then logs in by itself every morning.'
              : 'Create the key at groww.in/trade-api/api-keys and approve it there every trading day before 09:30.'}{' '}
            Stored encrypted and never shown again. Used for your prices and orders only.
          </small>
        </div>
      </div>

      <div className="set-col">
      <div className="at-card">
        <h3 className="set-card-title">
          <span aria-hidden="true">{ICONS.strategies}</span> Strategies
        </h3>
        <p className="set-sub">Choose how each strategy trades.</p>
        <ul className="set-list">
          {STRATEGIES.filter((s) => !s.pending).map((s) => {
            const options = [
              { value: 'off', label: 'Off', disabled: !unlocked },
              { value: 'paper', label: 'Paper', disabled: !unlocked },
              { value: 'live', label: 'Live', disabled: !unlocked || !liveEnabled || !s.liveCapable || !growwSaved }
            ]
            return (
              <li key={s.id} className="set-row">
                <div className="set-row-info">
                  <b>{s.name}</b>
                  <small>{s.tagline}</small>
                </div>
                <SegmentedControl
                  id={`mode-${s.id}`}
                  label={`${s.name} mode`}
                  options={options}
                  value={status?.strategyModes?.[s.id] || 'paper'}
                  onChange={(m) => changeMode(s, m)}
                />
              </li>
            )
          })}
        </ul>
        <p className="set-note">
          <span aria-hidden="true">{ICONS.info}</span>
          <span>
            <b>Off:</b> no new entries; open trades still exit. <b>Paper:</b> records trades without placing orders.
            {!growwSaved && ' Save your Groww login to trade; Live also needs it.'}
            {!liveEnabled && ' Live is unavailable until AUTO_TRADE_MODE=live is set on the server.'}
          </span>
        </p>
      </div>
      <div className="at-card">
        <h3 className="set-card-title">
          <span aria-hidden="true">{ICONS.info}</span> Telegram alerts
        </h3>
        <p className="set-sub">Sends symbol, entry, target and stop loss to your Telegram chat when a trade is entered.</p>
        <div className="at-token">
          <h4>Your chat id</h4>
          <div className="at-token-row">
            <input
              id="settings-telegram-chat"
              className="at-input"
              placeholder="e.g. 123456789 or @mychannel"
              aria-label="Telegram chat id"
              value={chatDraft}
              disabled={!unlocked || !alerts}
              onChange={(e) => setChatDraft(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && changeAlerts({ chatId: chatDraft.trim() }, 'Telegram chat id saved.')}
            />
            <button
              className="at-btn at-btn-primary"
              onClick={() => changeAlerts({ chatId: chatDraft.trim() }, 'Telegram chat id saved.')}
              disabled={busy || !unlocked || !alerts || chatDraft.trim() === (alerts?.chatId || '')}
            >
              Save
            </button>
          </div>
          <small>
            {alerts?.configured === false
              ? 'Alerts are unavailable until TELEGRAM_BOT_TOKEN is set on the server.'
              : 'Message the bot first so it can write to you. Leave empty to turn alerts off.'}
          </small>
        </div>
        <ul className="set-list">
          <li className="set-row">
            <div className="set-row-info">
              <b>All alerts</b>
              <small>Master switch</small>
            </div>
            <SegmentedControl
              id="alerts-enabled"
              label="Telegram alerts"
              options={[
                { value: 'off', label: 'Off', disabled: !unlocked || !alerts },
                { value: 'on', label: 'On', disabled: !unlocked || !alerts }
              ]}
              value={alerts?.enabled === false ? 'off' : 'on'}
              onChange={(v) => changeAlerts({ enabled: v === 'on' }, `Alerts turned ${v}.`)}
            />
          </li>
          {STRATEGIES.filter((s) => !s.pending).map((s) => (
            <li key={s.id} className="set-row">
              <div className="set-row-info">
                <b>{s.name}</b>
              </div>
              <SegmentedControl
                id={`alerts-${s.id}`}
                label={`${s.name} alerts`}
                options={[
                  { value: 'off', label: 'Off', disabled: !unlocked || !alerts || alerts.enabled === false },
                  { value: 'on', label: 'On', disabled: !unlocked || !alerts || alerts.enabled === false }
                ]}
                value={alerts?.strategies?.[s.id] === false ? 'off' : 'on'}
                onChange={(v) => changeAlerts({ strategies: { [s.id]: v === 'on' } }, `${s.name} alerts turned ${v}.`)}
              />
            </li>
          ))}
        </ul>
      </div>
      <div className="at-card">
        <h3 className="set-card-title">
          <span aria-hidden="true">{ICONS.limits}</span> Trade limits
        </h3>
        <p className="set-sub">For new trades only. Open trades keep their entry stop loss and target.</p>
        <div className="set-fields">
          {LIMIT_FIELDS.map((f) => (
            <div key={f.key} className="set-field">
              <label htmlFor={`limit-${f.key}`}>{f.label}</label>
              <input
                id={`limit-${f.key}`}
                className="at-input"
                type="number"
                inputMode="decimal"
                min={f.min}
                max={f.max}
                step={f.step}
                value={limits[f.key]}
                disabled={!unlocked || busy}
                onChange={(e) => setLimits((l) => ({ ...l, [f.key]: e.target.value }))}
                onKeyDown={(e) => e.key === 'Enter' && limitsChanged && !limitProblem && saveLimits()}
              />
              <small>{f.hint}</small>
            </div>
          ))}
        </div>
        {unlocked && limitsChanged && limitProblem && <p className="error">{limitProblem}</p>}
        <div className="set-actions">
          <button className="at-btn" onClick={() => setLimits(toDraft(status?.config))} disabled={busy || !limitsChanged}>
            Reset
          </button>
          <button className="at-btn at-btn-primary" onClick={saveLimits} disabled={busy || !unlocked || !limitsChanged || !!limitProblem}>
            Save limits
          </button>
        </div>
        <p className="set-note">
          <span aria-hidden="true">{ICONS.info}</span>
          <span>Daily configured spend = trade price × trades per day × strategies.</span>
        </p>
      </div>
      </div>
      </div>

      {loaded && liveEnabled && (
        <p className="set-warn" role="note">
          <span aria-hidden="true">{ICONS.warning}</span> Live mode places real orders on your Groww account. Review strategy modes before changing them.
        </p>
      )}

      <Toast notice={notice} onClose={closeNotice} />
    </section>
  )
}
