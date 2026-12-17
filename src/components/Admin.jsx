// Admin dashboard: who may sign up, and per-user status with disable / reset password / delete.

import { useCallback, useEffect, useState } from 'react'
import { fetchAdmin, userAction, allowListAction } from '../services/adminApi.js'
import { STRATEGIES } from '../strategies/index.js'
import Toast from './common/Toast.jsx'

const rupee = (v) => `${Number(v) >= 0 ? '+' : '-'}₹${Math.abs(Number(v)).toFixed(2)}`
const when = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : 'never')
const ACTIVE = STRATEGIES.filter((s) => !s.pending)

// "S1 paper · S2 live · S3 off": which strategies the user has switched on.
const modesLabel = (modes) =>
  ACTIVE.map((s) => `${s.name.replace('Strategy ', 'S')} ${modes?.[s.id] || 'paper'}`).join(' · ')

export default function Admin({ me }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState(null)
  const [email, setEmail] = useState('')
  const [resetFor, setResetFor] = useState(null) // user id whose password box is open
  const [newPassword, setNewPassword] = useState('')

  const notify = (text, tone = 'success') => setNotice({ id: Date.now(), text, tone })
  const closeNotice = useCallback(() => setNotice(null), [])

  const load = useCallback(async () => {
    setError('')
    try {
      setData(await fetchAdmin())
    } catch (err) {
      setError(err.message)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  // Runs a change, then shows the refreshed overview the server returns.
  const act = async (fn, okText) => {
    setBusy(true)
    try {
      setData(await fn())
      notify(okText)
      return true
    } catch (err) {
      notify(err.message, 'error')
      return false
    } finally {
      setBusy(false)
    }
  }

  const addEmail = async () => {
    if (await act(() => allowListAction('add', email), `${email.trim().toLowerCase()} can now sign up.`)) setEmail('')
  }

  const toggleDisabled = (u) => {
    const disabling = !u.disabled
    const note = disabling
      ? `Disable ${u.email}? They are signed out now and get no new trades. Open positions still exit.`
      : `Enable ${u.email}?`
    if (!window.confirm(note)) return
    act(() => userAction(disabling ? 'disable' : 'enable', u.id), `${u.email} ${disabling ? 'disabled' : 'enabled'}.`)
  }

  const remove = (u) => {
    if (!window.confirm(`Delete ${u.email} and all their trades and settings? This cannot be undone.`)) return
    act(() => userAction('delete', u.id), `${u.email} deleted.`)
  }

  const submitReset = async (u) => {
    const ok = await act(() => userAction('reset-password', u.id, { password: newPassword }), `Password reset for ${u.email}. They are signed out.`)
    if (ok) {
      setResetFor(null)
      setNewPassword('')
    }
  }

  const users = data?.users || []
  const allowed = data?.allowed

  return (
    <section className="at">
      {error && <p className="error">{error}</p>}

      <div className="at-card">
        <h3 className="set-card-title">Users ({users.length})</h3>
        {!data && !error && <p className="info">Loading…</p>}
        <ul className="set-list">
          {users.map((u) => {
            const self = u.id === me?.id
            const locked = self || u.isAdmin // admins cannot be disabled or deleted here
            return (
              <li key={u.id} className="set-row">
                <div className="set-row-info">
                  <b>
                    {u.email}
                    {u.isAdmin && ' (admin)'}
                    {u.disabled && ' · DISABLED'}
                  </b>
                  <small>
                    Joined {when(u.createdAt)} · last sign-in {when(u.lastLoginAt)}
                  </small>
                  <small>
                    {u.growwSaved ? `Groww ${u.growwMode === 'totp' ? 'TOTP' : 'key'} login saved` : 'No Groww login'}
                    {u.growwToken === 'ok' && ' · token OK today'}
                    {u.growwToken === 'failed' && ' · TOKEN FAILED today'}
                    {' · '}
                    {modesLabel(u.strategyModes)}
                  </small>
                  <small>
                    {u.openTrades} open · {u.tradesToday} trades today · today {rupee(u.todayPnl)} · total {rupee(u.totalPnl)}
                  </small>
                </div>
                <div className="at-actions">
                  <button className="at-btn" disabled={busy} onClick={() => (resetFor === u.id ? setResetFor(null) : setResetFor(u.id))}>
                    Reset password
                  </button>
                  <button className="at-btn" disabled={busy || locked} onClick={() => toggleDisabled(u)}>
                    {u.disabled ? 'Enable' : 'Disable'}
                  </button>
                  <button className="at-btn" disabled={busy || locked} onClick={() => remove(u)}>
                    Delete
                  </button>
                </div>
                {resetFor === u.id && (
                  <div className="at-token-row" style={{ flexBasis: '100%' }}>
                    <input
                      className="at-input"
                      type="password"
                      autoComplete="new-password"
                      placeholder="New password (8 or more characters)"
                      aria-label={`New password for ${u.email}`}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && newPassword.length >= 8 && submitReset(u)}
                    />
                    <button className="at-btn at-btn-primary" disabled={busy || newPassword.length < 8} onClick={() => submitReset(u)}>
                      Set password
                    </button>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
        {data && !users.length && <p className="info">No one has signed up yet.</p>}
      </div>

      <div className="at-card">
        <h3 className="set-card-title">Who can sign up</h3>
        <p className="set-sub">Only these emails can create an account. Add someone here, then ask them to register.</p>
        <div className="at-token-row">
          <input
            className="at-input"
            type="email"
            placeholder="person@example.com"
            aria-label="Email to allow"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && email && addEmail()}
          />
          <button className="at-btn at-btn-primary" disabled={busy || !email} onClick={addEmail}>
            Allow
          </button>
        </div>
        <ul className="set-list">
          {(allowed?.added || []).map((e) => {
            const registered = users.some((u) => u.email === e)
            return (
              <li key={e} className="set-row">
                <div className="set-row-info">
                  <b>{e}</b>
                  <small>{registered ? 'Registered' : 'Not registered yet'}</small>
                </div>
                <button className="at-btn" disabled={busy} onClick={() => act(() => allowListAction('remove', e), `${e} removed.`)}>
                  Remove
                </button>
              </li>
            )
          })}
          {(allowed?.fromEnv || []).map((e) => (
            <li key={`env-${e}`} className="set-row">
              <div className="set-row-info">
                <b>{e}</b>
                <small>Set in ALLOWED_EMAILS on the server (change it there)</small>
              </div>
            </li>
          ))}
        </ul>
        <p className="set-note">
          Removing an email stops new sign-ups with it. It does not delete an existing account; use Disable or Delete for that.
        </p>
      </div>

      <Toast notice={notice} onClose={closeNotice} />
    </section>
  )
}
