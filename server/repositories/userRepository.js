// Repository: user accounts, the sign-up allow-list and login throttling, stored in Redis.
//   user:<id>          { id, email, passHash, ver, disabled, createdAt, lastLoginAt }
//   email:<email>      <id>   (SET NX, so an email can register only once)
//   users              set of user ids (the scheduler runs a trade cycle for each)
//   allowed_emails     set of emails the admin allowed to register (on top of the env list)

import { randomUUID } from 'node:crypto'
import { redis } from './redis.js'

export const getUser = async (id) => (await redis().get(`user:${id}`)) ?? null

export async function getUserByEmail(email) {
  const id = await redis().get(`email:${email}`)
  return id ? getUser(id) : null
}

// Returns { id, email, ver }, or null when the email is already registered.
export async function createUser({ email, passHash }) {
  const id = randomUUID()
  if (!(await redis().set(`email:${email}`, id, { nx: true }))) return null
  await redis().set(`user:${id}`, { id, email, passHash, ver: 0, disabled: false, createdAt: new Date().toISOString(), lastLoginAt: null })
  await redis().sadd('users', id)
  return { id, email, ver: 0 }
}

// Merge `patch` into a user record. Returns the new record, or null when the user does not exist.
export async function updateUser(id, patch) {
  const user = await getUser(id)
  if (!user) return null
  const next = { ...user, ...patch }
  await redis().set(`user:${id}`, next)
  return next
}

export async function deleteUser(user) {
  await redis().del(`user:${user.id}`)
  await redis().del(`email:${user.email}`)
  await redis().del(`loginfail:${user.email}`)
  await redis().srem('users', user.id)
}

export const listUserIds = async () => (await redis().smembers('users')) || []

export async function listUsers() {
  return (await Promise.all((await listUserIds()).map(getUser))).filter(Boolean)
}

// ---- Sign-up allow-list managed by the admin ----

export const listAllowedEmails = async () => (await redis().smembers('allowed_emails')) || []
export const isEmailInAllowList = async (email) => !!(await redis().sismember('allowed_emails', email))
export const addAllowedEmail = (email) => redis().sadd('allowed_emails', email)
export const removeAllowedEmail = (email) => redis().srem('allowed_emails', email)

// ---- Failed sign-ins per email, expiring after the lockout window ----

const failKey = (email) => `loginfail:${email}`
export const loginFailures = async (email) => Number(await redis().get(failKey(email))) || 0

export async function recordLoginFailure(email, windowSeconds) {
  await redis().incr(failKey(email))
  await redis().expire(failKey(email), windowSeconds)
}

export const clearLoginFailures = (email) => redis().del(failKey(email))
