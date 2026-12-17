// Crypto helpers: password hashing, session signing and encryption of stored secrets.
// Built on node:crypto only, so no extra dependencies.

import { scrypt, randomBytes, createHmac, createCipheriv, createDecipheriv, createHash, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

const scryptAsync = promisify(scrypt)

const secret = (name) => {
  const value = process.env[name]
  if (!value || value.length < 16) {
    throw Object.assign(new Error(`Server is missing ${name} (at least 16 characters).`), { status: 500 })
  }
  return value
}

export function safeEqual(a, b) {
  const x = Buffer.from(String(a))
  const y = Buffer.from(String(b))
  return x.length === y.length && timingSafeEqual(x, y)
}

// "salt:hash" (hex). scrypt is deliberately slow, so stolen hashes are expensive to crack.
export async function hashPassword(password) {
  const salt = randomBytes(16)
  const hash = await scryptAsync(password, salt, 64)
  return `${salt.toString('hex')}:${hash.toString('hex')}`
}

export async function verifyPassword(password, stored) {
  const [saltHex, hashHex] = String(stored).split(':')
  if (!saltHex || !hashHex) return false
  const expected = Buffer.from(hashHex, 'hex')
  const actual = await scryptAsync(password, Buffer.from(saltHex, 'hex'), expected.length)
  return timingSafeEqual(actual, expected)
}

// HMAC signature for session cookies.
export const sign = (value) => createHmac('sha256', secret('SESSION_SECRET')).update(value).digest('base64url')

const encryptionKey = () => createHash('sha256').update(secret('ENCRYPTION_KEY')).digest()

// AES-256-GCM. Output: iv.tag.ciphertext (base64url). Used for Groww credentials and tokens.
export function encrypt(text) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv)
  const data = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()])
  return [iv, cipher.getAuthTag(), data].map((b) => b.toString('base64url')).join('.')
}

export function decrypt(payload) {
  const [iv, tag, data] = String(payload).split('.').map((p) => Buffer.from(p, 'base64url'))
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
}
