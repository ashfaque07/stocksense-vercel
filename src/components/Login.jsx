// Sign in / create account. Accounts can only be created for emails the owner allow-listed.

import { useState } from 'react'
import { login, register } from '../services/authApi.js'

export default function Login({ onSignedIn }) {
  const [mode, setMode] = useState('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const creating = mode === 'register'

  const submit = async (e) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      onSignedIn(await (creating ? register : login)(email, password))
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="login">
      <form className="at-card login-card" onSubmit={submit}>
        <h2>StockSense</h2>
        <p className="set-sub">{creating ? 'Create your account' : 'Sign in to continue'}</p>
        <input
          className="at-input"
          type="email"
          placeholder="Email"
          aria-label="Email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
        />
        <input
          className="at-input"
          type="password"
          placeholder={creating ? 'Password (8 or more characters)' : 'Password'}
          aria-label="Password"
          autoComplete={creating ? 'new-password' : 'current-password'}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          minLength={creating ? 8 : undefined}
          required
        />
        {error && <p className="error">{error}</p>}
        <button className="at-btn at-btn-primary" type="submit" disabled={busy || !email || !password}>
          {busy ? 'Please wait…' : creating ? 'Create account' : 'Sign in'}
        </button>
        <button
          className="login-switch"
          type="button"
          onClick={() => {
            setMode(creating ? 'login' : 'register')
            setError('')
          }}
        >
          {creating ? 'Already have an account? Sign in' : 'First time? Create an account'}
        </button>
      </form>
    </div>
  )
}
