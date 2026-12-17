// Controller: /api/auth/* (me, login, register, logout).

import { register, login, startSession, endSession, currentUser, publicUser } from '../services/authService.js'

const send = (res, status, body) => {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(body))
}

export async function handleAuth(action, req, res) {
  try {
    if (action === 'me') {
      if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed.' })
      const user = await currentUser(req)
      return user ? send(res, 200, { user }) : send(res, 401, { error: 'Not signed in.' })
    }
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed.' })

    const body = req.body || {}
    if (action === 'login') {
      const user = await login(body.email, body.password)
      startSession(req, res, user)
      return send(res, 200, { user: publicUser(user) })
    }
    if (action === 'register') {
      const user = await register(body.email, body.password)
      startSession(req, res, user)
      return send(res, 201, { user: publicUser(user) })
    }
    if (action === 'logout') {
      endSession(req, res)
      return send(res, 200, { ok: true })
    }
    return send(res, 404, { error: 'Not found.' })
  } catch (err) {
    if (!err.status) console.error('[auth]', err)
    send(res, err.status || 500, { error: err.status ? err.message : 'Authentication failed.' })
  }
}
