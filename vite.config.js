import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

// Local dev only: serves /api/* by running the same handler Vercel runs in production
// (api/[...route].js), so `npm run dev` needs no Vercel CLI or login. Reads variables from .env.
function localApi() {
  return {
    name: 'local-api',
    apply: 'serve',
    configureServer(server) {
      Object.assign(process.env, loadEnv('development', process.cwd(), ''))

      server.middlewares.use(async (req, res, next) => {
        if (!req.url.startsWith('/api/')) return next()

        // Vercel parses JSON bodies before calling the handler; do the same here.
        let raw = ''
        for await (const chunk of req) raw += chunk
        try {
          req.body = raw ? JSON.parse(raw) : {}
        } catch {
          req.body = {}
        }

        try {
          const { default: handler } = await server.ssrLoadModule('/api/[...route].js')
          await handler(req, res)
        } catch (err) {
          console.error('[api]', err)
          if (!res.headersSent) {
            res.statusCode = 500
            res.setHeader('Content-Type', 'application/json')
          }
          res.end(JSON.stringify({ error: err?.message || 'Internal error.' }))
        }
      })
    }
  }
}

export default defineConfig({
  plugins: [react(), localApi()]
})
