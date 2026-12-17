// Service: accounts and sessions.
//
// Who may register: emails in ALLOWED_EMAILS (env), ADMIN_EMAILS (env), or added by an admin on the
// Admin page. Admins are the emails in ADMIN_EMAILS. Passwords are hashed with scrypt. A session is a
// signed, HttpOnly cookie carrying the user id, a session version and an expiry (stateless). Bumping
// the user's version (password reset) or disabling the user ends every session at once, because the
// user record is checked on each request.

import { hashPassword, verifyPassword, sign, safeEqual } from '../utils/crypto.js'
import {
  createUser,
  getUser,
  getUserByEmail,
  updateUser,
  isEmailInAllowList,
  loginFailures,
  recordLoginFailure,
  clearLoginFailures
} from '../repositories/userRepository.js'

const COOKIE = 'ss_session'
const SESSION_SECONDS = 7 * 24 * 3600
const MAX_FAILURES = 8
const LOCKOUT_SECONDS = 15 * 60
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}$/
// Compared against when the account does not exist, so a missing account takes as long as a wrong password.
const DUMMY_HASH = `${'0'.repeat(32)}:${'0'.repeat(128)}`

const fail = (status, message) => Object.assign(new Error(message), { status })
export const normalizeEmail = (email) => String(email || '').trim().toLowerCase()
export const isValidEmail = (email) => EMAIL_RE.test(email)
export const validatePassword = (password) => {
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    throw fail(400, 'Password must be 8 to 128 characters.')
  }
}

const emailList = (name) => new Set(String(process.env[name] || '').split(',').map(normalizeEmail).filter(Boolean))
export const envAllowedEmails = () => [...emailList('ALLOWED_EMAILS')]
export const adminEmails = () => emailList('ADMIN_EMAILS')
export const isAdminEmail = (email) => adminEmails().has(email)

async function mayRegister(email) {
  return emailList('ALLOWED_EMAILS').has(email) || isAdminEmail(email) || (await isEmailInAllowList(email))
}

export async function register(rawEmail, password) {
  const email = normalizeEmail(rawEmail)
  if (!isValidEmail(email)) throw fail(400, 'Enter a valid email.')
  validatePassword(password)
  if (!(await mayRegister(email))) throw fail(403, 'This email is not allowed to register. Ask the owner to add it.')
  const user = await createUser({ email, passHash: await hashPassword(password) })
  if (!user) throw fail(409, 'An account with this email already exists. Sign in instead.')
  return user
}

export async function login(rawEmail, password) {
  const email = normalizeEmail(rawEmail)
  if (!isValidEmail(email) || typeof password !== 'string' || password.length > 128) {
    throw fail(400, 'Invalid email or password.')
  }
  if ((await loginFailures(email)) >= MAX_FAILURES) throw fail(429, 'Too many failed attempts. Try again in 15 minutes.')

  const user = await getUserByEmail(email)
  const ok = await verifyPassword(password, user?.passHash || DUMMY_HASH)
  if (!user || !ok) {
    await recordLoginFailure(email, LOCKOUT_SECONDS)
    throw fail(401, 'Invalid email or password.')
  }
  // Only said after the password was right, so it does not reveal which emails have accounts.
  if (user.disabled) throw fail(403, 'This account is disabled. Contact the owner.')
  await clearLoginFailures(email)
  await updateUser(user.id, { lastLoginAt: new Date().toISOString() })
  return { id: user.id, email: user.email, ver: user.ver || 0 }
}

// ---- Sessions ----

function setCookie(req, res, value, maxAge) {
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''
  res.setHeader('Set-Cookie', `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`)
}

export function startSession(req, res, user) {
  const value = `${user.id}.${user.ver || 0}.${Math.floor(Date.now() / 1000) + SESSION_SECONDS}`
  setCookie(req, res, `${value}.${sign(value)}`, SESSION_SECONDS)
}

export const endSession = (req, res) => setCookie(req, res, '', 0)

function readCookie(header, name) {
  for (const part of String(header || '').split(';')) {
    const [key, ...rest] = part.trim().split('=')
    if (key === name) return rest.join('=')
  }
  return null
}

// What the browser is told about a user.
export const publicUser = (user) => ({ id: user.id, email: user.email, isAdmin: isAdminEmail(user.email) })

// The signed-in user ({ id, email, isAdmin }) for a request, or null.
export async function currentUser(req) {
  const raw = readCookie(req.headers.cookie, COOKIE)
  const [id, ver, exp, sig] = String(raw || '').split('.')
  if (!id || ver === undefined || !exp || !sig) return null
  if (!safeEqual(sig, sign(`${id}.${ver}.${exp}`)) || Number(exp) < Date.now() / 1000) return null
  // Looked up on every request, so disabling or deleting a user, or resetting their password, cuts off
  // their session at once.
  const user = await getUser(id)
  if (!user || user.disabled || (user.ver || 0) !== Number(ver)) return null
  return publicUser(user)
}
