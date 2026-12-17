// Creates (or updates) the two cron-job.org jobs that drive the app, because Vercel Hobby only allows
// daily crons. Safe to run again: jobs are matched by title and updated in place.
//
//   npm run cron:setup     create or update both jobs
//   npm run cron:status    show each job's last and next run
//   npm run cron:remove    delete both jobs
//
// Reads from .env (never printed): CRONJOB_API_KEY (cron-job.org Console > Settings), APP_URL (your
// production URL, https), CRON_SECRET (must equal the CRON_SECRET set in Vercel).

import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const API = 'https://api.cron-job.org'
const TIMEZONE = 'Asia/Kolkata'
const range = (from, to, step = 1) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step)

// The app only acts inside market hours and skips the rest cheaply, so these windows can be generous.
const WEEKDAYS = [1, 2, 3, 4, 5]
export const JOBS = [
  {
    // Before the market opens: every user's Groww token is fetched, so a broken login shows up before
    // 09:30. Repeats a few times in case Groww was briefly down or the key was approved late.
    title: 'StockSense groww-token',
    path: '/api/groww-token',
    hours: [8],
    minutes: [30, 40, 50]
  },
  {
    title: 'StockSense trade-run',
    path: '/api/trade-run',
    hours: range(9, 15),
    minutes: [-1] // every minute: a trade cycle for every user
  },
  {
    title: 'StockSense trending-refresh',
    path: '/api/trending-refresh',
    hours: range(9, 15),
    minutes: range(0, 55, 5) // every 5 minutes
  }
]

const LAST_STATUS = [
  'not run yet', 'OK', 'DNS error', 'could not connect', 'HTTP error', 'timeout',
  'too much response data', 'invalid URL', 'internal error', 'unknown failure', 'challenge page'
]

export function readConfig(env) {
  const apiKey = String(env.CRONJOB_API_KEY || '').trim()
  const secret = String(env.CRON_SECRET || '').trim()
  const appUrl = String(env.APP_URL || '').trim().replace(/\/+$/, '')
  const missing = [['CRONJOB_API_KEY', apiKey], ['APP_URL', appUrl], ['CRON_SECRET', secret]].filter(([, v]) => !v).map(([k]) => k)
  if (missing.length) throw new Error(`Set ${missing.join(', ')} in .env first.`)
  if (!/^https:\/\/[^/\s]+$/.test(appUrl)) {
    throw new Error('APP_URL must be your public https address with no path, e.g. https://my-app.vercel.app')
  }
  if (secret.length < 16) throw new Error('CRON_SECRET must be at least 16 characters.')
  return { apiKey, appUrl, secret }
}

async function api(apiKey, method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000)
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const hint =
      res.status === 401 ? ' (check CRONJOB_API_KEY)'
      : res.status === 403 ? ' (the API key is restricted to other IP addresses in the cron-job.org console)'
      : res.status === 429 ? ' (rate limit or daily quota: wait a minute and run again)'
      : ''
    throw new Error(`cron-job.org answered ${res.status}${hint}`)
  }
  return data
}

// One call to the deployed endpoint, exactly as the scheduler will make it.
async function probe(url, secret) {
  try {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(55000) })
    return res.status
  } catch (err) {
    return `no response (${err.cause?.code || err.message})`
  }
}

const probeAdvice = (status) =>
  status === 401
    ? 'rejected with 401. CRON_SECRET here must equal CRON_SECRET in Vercel (redeploy after changing it), and Vercel Deployment Protection must not be blocking the URL.'
    : status === 404
      ? 'not found (404). Check APP_URL and that the latest commit is deployed.'
      : `answered ${status}.`

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const jobBody = (job, cfg) => ({
  title: job.title,
  url: `${cfg.appUrl}${job.path}`,
  enabled: true,
  saveResponses: true, // the response is only a count summary, no user details
  requestMethod: 0, // GET
  requestTimeout: 60,
  schedule: { timezone: TIMEZONE, expiresAt: 0, hours: job.hours, minutes: job.minutes, mdays: [-1], months: [-1], wdays: WEEKDAYS },
  extendedData: { headers: { Authorization: `Bearer ${cfg.secret}` } },
  // Email when a job keeps failing, or when cron-job.org switches it off after repeated failures.
  notification: { onFailure: true, onFailureCount: 3, onDisable: true }
})

const ours = (jobs) => JOBS.map((job) => ({ job, existing: jobs.filter((j) => j.title === job.title) }))
const listJobs = async (apiKey) => (await api(apiKey, 'GET', '/jobs')).jobs || []

export async function setup(cfg, { skipCheck = false, log = console.log, pause = () => sleep(1300) } = {}) {
  if (!skipCheck) {
    const problems = []
    for (const job of JOBS) {
      const status = await probe(`${cfg.appUrl}${job.path}`, cfg.secret)
      if (status !== 200) problems.push(`${job.path} ${probeAdvice(status)}`)
    }
    if (problems.length) {
      throw new Error(`The app is not ready, so no jobs were created:\n  - ${problems.join('\n  - ')}\n(Use --skip-check to create them anyway.)`)
    }
    log('App check passed: both endpoints accepted CRON_SECRET.')
  }

  const jobs = await listJobs(cfg.apiKey)
  let wrote = 0
  for (const { job, existing } of ours(jobs)) {
    if (wrote++) await pause() // creating is limited to 1 request per second
    if (existing.length) {
      await api(cfg.apiKey, 'PATCH', `/jobs/${existing[0].jobId}`, { job: jobBody(job, cfg) })
      log(`Updated  ${job.title}${existing.length > 1 ? ` (${existing.length} jobs share this title; only the first was updated, delete the others in the console)` : ''}`)
    } else {
      await api(cfg.apiKey, 'PUT', '/jobs', { job: jobBody(job, cfg) })
      log(`Created  ${job.title}`)
    }
  }
  log('Done. Weekdays in Asia/Kolkata: groww-token 08:30, 08:40, 08:50; trade-run every minute 09:00-15:59; trending-refresh every 5 minutes 09:00-15:55.')
}

export async function status(cfg, { log = console.log } = {}) {
  const jobs = await listJobs(cfg.apiKey)
  const when = (s) => (s ? new Date(s * 1000).toLocaleString('en-IN', { timeZone: TIMEZONE, dateStyle: 'medium', timeStyle: 'short' }) : '-')
  for (const { job, existing } of ours(jobs)) {
    if (!existing.length) {
      log(`${job.title}: not created (run npm run cron:setup)`)
      continue
    }
    const j = existing[0]
    log(`${job.title}: ${j.enabled ? 'enabled' : 'DISABLED'} | last run ${when(j.lastExecution)} (${LAST_STATUS[j.lastStatus] ?? j.lastStatus}) | next ${when(j.nextExecution)}`)
  }
}

export async function remove(cfg, { log = console.log } = {}) {
  const jobs = await listJobs(cfg.apiKey)
  for (const { job, existing } of ours(jobs)) {
    for (const j of existing) {
      await api(cfg.apiKey, 'DELETE', `/jobs/${j.jobId}`)
      log(`Deleted  ${job.title}`)
    }
    if (!existing.length) log(`${job.title}: nothing to delete`)
  }
}

async function main() {
  const args = process.argv.slice(2)
  try {
    try {
      process.loadEnvFile(join(dirname(fileURLToPath(import.meta.url)), '..', '.env')) // Node 20.12+; variables already set in the shell win
    } catch {
      // no .env file: use the shell environment
    }
    const cfg = readConfig(process.env)
    if (args.includes('--status')) await status(cfg)
    else if (args.includes('--remove')) await remove(cfg)
    else await setup(cfg, { skipCheck: args.includes('--skip-check') })
  } catch (err) {
    console.error(`Error: ${err.message}`)
    process.exit(1)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
