// Service: admin controls over users. Every function takes the acting admin first, and an admin can
// never disable or delete themselves or another admin (so the owner cannot be locked out).

import { hashPassword } from '../utils/crypto.js'
import {
  getUser,
  listUsers,
  updateUser,
  deleteUser,
  listAllowedEmails,
  addAllowedEmail,
  removeAllowedEmail,
  clearLoginFailures
} from '../repositories/userRepository.js'
import { listTrades, deleteUserData } from '../repositories/tradeRepository.js'
import { getGrowwStatus } from './growwClient.js'
import { getStrategyModes } from './tradeService.js'
import { istHolidayKey } from './trendingService.js'
import { isAdminEmail, envAllowedEmails, normalizeEmail, isValidEmail, validatePassword } from './authService.js'

const fail = (status, message) => Object.assign(new Error(message), { status })
const round2 = (n) => Math.round(n * 100) / 100

// One row per user for the dashboard. No secrets: only whether a Groww login exists.
async function summarize(user) {
  const trades = await listTrades(user.id, 1000)
  const today = istHolidayKey()
  const closed = trades.filter((t) => t.status === 'CLOSED')
  const groww = await getGrowwStatus(user.id)
  return {
    id: user.id,
    email: user.email,
    isAdmin: isAdminEmail(user.email),
    disabled: !!user.disabled,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt || null,
    growwSaved: groww.configured,
    growwMode: groww.mode,
    growwToken: groww.token ? (groww.token.ok ? 'ok' : 'failed') : null,
    strategyModes: await getStrategyModes(user.id),
    openTrades: trades.filter((t) => t.status === 'OPEN').length,
    tradesToday: trades.filter((t) => t.trade_date === today && t.status !== 'REJECTED').length,
    todayPnl: round2(closed.filter((t) => t.trade_date === today).reduce((s, t) => s + Number(t.pnl || 0), 0)),
    totalPnl: round2(closed.reduce((s, t) => s + Number(t.pnl || 0), 0))
  }
}

export async function getOverview() {
  const users = await listUsers()
  const rows = await Promise.all(users.map(summarize))
  rows.sort((a, b) => a.email.localeCompare(b.email))
  return { users: rows, allowed: { fromEnv: envAllowedEmails(), added: (await listAllowedEmails()).sort() } }
}

// Loads the target of an action and refuses the ones an admin must not touch.
async function target(actor, id, { allowSelf = false, allowAdmin = false } = {}) {
  const user = await getUser(String(id || ''))
  if (!user) throw fail(404, 'User not found.')
  if (!allowSelf && user.id === actor.id) throw fail(400, 'You cannot do this to your own account.')
  if (!allowAdmin && isAdminEmail(user.email)) throw fail(400, 'You cannot do this to an admin account.')
  return user
}

// A disabled user is signed out immediately and gets no new trades. Their open positions still exit.
export async function setDisabled(actor, id, disabled) {
  const user = await target(actor, id)
  await updateUser(user.id, { disabled: !!disabled })
}

// Sets a new password and signs the user out everywhere. Also clears a login lockout.
export async function resetPassword(actor, id, password) {
  const user = await target(actor, id, { allowSelf: true, allowAdmin: true })
  validatePassword(password)
  const next = await updateUser(user.id, { passHash: await hashPassword(password), ver: (user.ver || 0) + 1 })
  await clearLoginFailures(user.email)
  return next
}

// Deletes the account and all its data. Refused while the user still has open positions, since
// nothing would manage them any more: disable the user, let them close, then delete.
export async function removeUser(actor, id) {
  const user = await target(actor, id)
  const trades = await listTrades(user.id, 1000)
  if (trades.some((t) => t.status === 'OPEN' || t.status === 'PENDING')) {
    throw fail(409, 'This user has open positions. Disable the account and delete it after they are closed.')
  }
  await deleteUserData(user.id)
  await deleteUser(user)
}

export async function changeAllowList(action, rawEmail) {
  const email = normalizeEmail(rawEmail)
  if (!isValidEmail(email)) throw fail(400, 'Enter a valid email.')
  if (action === 'add') await addAllowedEmail(email)
  else if (action === 'remove') await removeAllowedEmail(email)
  else throw fail(400, 'Unknown action.')
}
