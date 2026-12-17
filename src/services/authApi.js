// Sign-in API client. The session lives in an HttpOnly cookie set by the server.

async function post(path, body) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {})
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`)
  return data
}

// The signed-in user ({ id, email }), or null when not signed in.
export async function fetchMe() {
  const res = await fetch('/api/auth/me', { cache: 'no-store' })
  if (res.status === 401) return null
  if (!res.ok) throw new Error(`Request failed (${res.status})`)
  return (await res.json()).user
}

export const login = (email, password) => post('/api/auth/login', { email, password }).then((d) => d.user)

export const register = (email, password) => post('/api/auth/register', { email, password }).then((d) => d.user)

export const logout = () => post('/api/auth/logout')
