// Controller: /api/admin/* for administrators only.
//   GET  /api/admin/users     overview (users + sign-up allow-list)
//   POST /api/admin/users     { action: 'disable' | 'enable' | 'reset-password' | 'delete', id, password? }
//   POST /api/admin/allowed   { action: 'add' | 'remove', email }

import { getOverview, setDisabled, resetPassword, removeUser, changeAllowList } from '../services/adminService.js'
import { startSession } from '../services/authService.js'

const send = (res, status, body) => {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(body))
}

export async function handleAdmin(route, req, res, actor) {
  if (!actor.isAdmin) return send(res, 403, { error: 'Admins only.' })
  try {
    if (route === 'users' && req.method === 'GET') return send(res, 200, await getOverview())
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed.' })

    const { action, id, password, email } = req.body || {}
    if (route === 'users') {
      if (action === 'disable' || action === 'enable') await setDisabled(actor, id, action === 'disable')
      else if (action === 'delete') await removeUser(actor, id)
      else if (action === 'reset-password') {
        const user = await resetPassword(actor, id, password)
        // Resetting your own password ends your session too; keep the admin signed in.
        if (user.id === actor.id) startSession(req, res, user)
      } else return send(res, 400, { error: 'Unknown action.' })
      return send(res, 200, await getOverview())
    }
    if (route === 'allowed') {
      await changeAllowList(action, email)
      return send(res, 200, await getOverview())
    }
    return send(res, 404, { error: 'Not found.' })
  } catch (err) {
    if (!err.status) console.error('[admin]', err)
    send(res, err.status || 500, { error: err.status ? err.message : 'Admin request failed.' })
  }
}
