// TOTP (RFC 6238: HMAC-SHA1, 30 second step, 6 digits). Used for Groww's TOTP login, where the code is
// generated from the secret shown once on Groww's API keys page.

import { createHmac } from 'node:crypto'

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

// Throws when the text is not valid base32. Spaces, dashes and '=' padding are ignored.
export function base32Decode(input) {
  const clean = String(input).toUpperCase().replace(/[\s=-]/g, '')
  if (!clean) throw new Error('empty')
  let bits = ''
  for (const ch of clean) {
    const v = BASE32.indexOf(ch)
    if (v < 0) throw new Error('not base32')
    bits += v.toString(2).padStart(5, '0')
  }
  const bytes = []
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2))
  return Buffer.from(bytes)
}

export function isBase32(input) {
  try {
    base32Decode(input)
    return true
  } catch {
    return false
  }
}

export function generateTotp(secret, nowMs = Date.now()) {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(nowMs / 1000 / 30)))
  const hmac = createHmac('sha1', base32Decode(secret)).update(counter).digest()
  const offset = hmac[hmac.length - 1] & 0x0f
  const code = (hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000
  return String(code).padStart(6, '0')
}
