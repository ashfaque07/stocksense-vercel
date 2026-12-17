// Static-IP relay for the Groww Trading API. Runs on a server with a fixed public IP (e.g. the Oracle VM)
// that you register with Groww, so Groww always sees that IP while the app itself runs on Vercel.
//
//   RELAY_SECRET=<long random string> node groww-relay.cjs          (or: pm2 start groww-relay.cjs --name groww-relay)
//
// It has no dependencies and needs Node 18+. It is a standalone file on purpose (.cjs: it works without a
// package.json next to it).
//
// What it does: forwards a request to https://api.groww.in unchanged (method, path, query, body and the
// Authorization / Content-Type / Accept / X-API-VERSION headers) and returns Groww's answer. Only the Groww
// API paths the app uses are allowed, and every request needs the shared secret, so it is not an open proxy.
//
// Put it behind HTTPS (Caddy, nginx or a Cloudflare Tunnel): the requests carry users' Groww access tokens,
// and the app refuses to use a plain http:// relay.
//
// Env: RELAY_SECRET (required, 16+ chars, must equal GROWW_RELAY_SECRET in Vercel), PORT (default 3000),
//      HOST (default 0.0.0.0; use 127.0.0.1 when a reverse proxy on the same machine fronts it),
//      GROWW_UPSTREAM (default https://api.groww.in; only changed for testing).

const http = require('node:http')
const { timingSafeEqual } = require('node:crypto')

const SECRET = process.env.RELAY_SECRET || ''
if (SECRET.length < 16) {
  console.error('Set RELAY_SECRET to a long random string (16 or more characters).')
  process.exit(1)
}
const UPSTREAM = (process.env.GROWW_UPSTREAM || 'https://api.groww.in').replace(/\/+$/, '')
const PORT = Number(process.env.PORT) || 3000
const HOST = process.env.HOST || '0.0.0.0'
const MAX_BODY = 1024 * 1024
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])
// The Groww API areas the app calls. Anything else is refused.
const ALLOWED_PATH = /^\/v1\/(order|order-advance|token|live-data|margins|portfolio)(\/|$)/
const FORWARD_HEADERS = ['authorization', 'content-type', 'accept', 'x-api-version']

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a))
  const y = Buffer.from(String(b))
  return x.length === y.length && timingSafeEqual(x, y)
}

// Same shape as a Groww error, so the app reports relay problems the way it reports Groww ones.
const fail = (res, status, code, message) => {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ status: 'FAILURE', error: { code, message } }))
}

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) return null
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

http
  .createServer(async (req, res) => {
    const started = Date.now()
    const done = (status, path) => console.log(`${req.method} ${path} -> ${status} ${Date.now() - started}ms`)

    // Open on purpose: lets you check the relay is up. Reveals nothing.
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      return res.end('{"ok":true}')
    }

    if (!safeEqual(req.headers['x-relay-secret'] || '', SECRET)) {
      done(403, '(refused)')
      return fail(res, 403, 'RELAY_AUTH', 'Relay refused the request: wrong or missing GROWW_RELAY_SECRET.')
    }
    if (!METHODS.has(req.method)) return fail(res, 405, 'RELAY_METHOD', 'Method not allowed.')

    // URL parsing resolves "../" and similar, so the check below sees the path that will really be sent.
    let target
    try {
      target = new URL(req.url, 'http://relay')
    } catch {
      return fail(res, 400, 'RELAY_PATH', 'Bad request path.')
    }
    if (target.pathname.includes('//') || !ALLOWED_PATH.test(target.pathname)) {
      done(404, target.pathname)
      return fail(res, 404, 'RELAY_PATH', 'This path is not forwarded by the relay.')
    }

    const body = ['GET', 'HEAD'].includes(req.method) ? null : await readBody(req)
    if (body === null && !['GET', 'HEAD'].includes(req.method)) return fail(res, 413, 'RELAY_SIZE', 'Request body too large.')

    const headers = {}
    for (const name of FORWARD_HEADERS) if (req.headers[name]) headers[name] = req.headers[name]

    try {
      const upstream = await fetch(UPSTREAM + target.pathname + target.search, {
        method: req.method,
        headers,
        // An empty body (e.g. a cancel with no payload) must be omitted, or fetch fails.
        body: body && body.length ? body : undefined,
        signal: AbortSignal.timeout(15000)
      })
      const text = await upstream.text()
      res.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('content-type') || 'application/json' })
      res.end(text)
      done(upstream.status, target.pathname)
    } catch (err) {
      // Not logged with headers or body: they hold access tokens.
      console.error('forward failed:', req.method, target.pathname, err.cause?.code || err.message)
      fail(res, 502, 'RELAY_UPSTREAM', `Relay could not reach Groww (${err.cause?.code || err.message}).`)
    }
  })
  .listen(PORT, HOST, () => console.log(`Groww relay listening on ${HOST}:${PORT}, forwarding to ${UPSTREAM}`))
