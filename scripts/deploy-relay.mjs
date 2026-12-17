// Deploys relay/groww-relay.cjs to the VM and (re)starts it under pm2 as "groww-relay", next to the
// existing "upstox-relay", which is never touched.
//
//   npm run relay:deploy    upload the file, restart it, then probe it from the VM
//   npm run relay:status    probe only (pm2 state, health, and a test call through to Groww)
//
// Reads .env (never printed):
//   RELAY_SSH_HOST      user@host of the VM, e.g. ubuntu@203.0.113.10
//   RELAY_SSH_KEY       path to the private key file
//   GROWW_RELAY_SECRET  the shared secret; the same value goes in Vercel (16+ chars)
//   RELAY_PORT          optional, default 3001 (3000 is the Upstox relay)
//   RELAY_BIND          optional, default 127.0.0.1 (only reachable from the VM itself, i.e. through the
//                       HTTPS proxy in front of it). Use 0.0.0.0 only for a quick test.
// The secret travels over ssh stdin, never on a command line, so it does not show up in process lists.

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const REMOTE_FILE = 'groww-relay.cjs' // relative to the VM user's home
const REMOTE_TEMP = 'groww-relay.new.cjs' // must end in .cjs or Node cannot syntax-check it
const LOCAL_FILE = 'relay/groww-relay.cjs' // relative to ROOT (scp reads "C:" as a host, so no absolute path)

export function readConfig(env) {
  const host = String(env.RELAY_SSH_HOST || '').trim()
  const key = String(env.RELAY_SSH_KEY || '').trim()
  const secret = String(env.GROWW_RELAY_SECRET || '').trim()
  const port = String(env.RELAY_PORT || '3001').trim()
  const bind = String(env.RELAY_BIND || '127.0.0.1').trim()

  const missing = [['RELAY_SSH_HOST', host], ['RELAY_SSH_KEY', key], ['GROWW_RELAY_SECRET', secret]].filter(([, v]) => !v).map(([k]) => k)
  if (missing.length) throw new Error(`Set ${missing.join(', ')} in .env first.`)
  if (!/^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+$/.test(host)) throw new Error('RELAY_SSH_HOST must look like user@host.')
  if (!existsSync(key)) throw new Error(`The SSH key file was not found: ${key}`)
  // Only these characters, so the secret can sit inside single quotes in the remote script without escaping.
  if (!/^[A-Za-z0-9._~+=-]{16,}$/.test(secret)) {
    throw new Error('GROWW_RELAY_SECRET must be 16+ characters of letters, digits and . _ ~ + = - only.')
  }
  if (!/^\d{2,5}$/.test(port) || Number(port) === 3000) throw new Error('RELAY_PORT must be a port number other than 3000 (the Upstox relay).')
  if (!/^[0-9a-fA-F.:]+$/.test(bind)) throw new Error('RELAY_BIND must be an IP address such as 127.0.0.1.')
  return { host, key, secret, port, bind }
}

const sshArgs = (cfg) => ['-i', cfg.key, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15']

function run(cmd, args, { input = '' } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: ROOT, stdio: ['pipe', 'inherit', 'inherit'] })
    child.on('error', (err) => reject(new Error(`Could not run ${cmd}: ${err.message}`)))
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} failed (exit code ${code}).`))))
    child.stdin.on('error', () => {}) // the remote side may close early; the exit code tells the story
    child.stdin.end(input)
  })
}

// What runs on the VM after an upload: check the file, swap it in, (re)start only groww-relay.
export function deployScript({ secret, port, bind }) {
  return `set -e
cd ~
echo "node $(node -v) on the VM"
rm -f ${REMOTE_FILE}.new
node --check ${REMOTE_TEMP}
if [ -f ${REMOTE_FILE} ]; then cp ${REMOTE_FILE} ${REMOTE_FILE}.bak; fi
mv ${REMOTE_TEMP} ${REMOTE_FILE}
SECRET='${secret}'
if pm2 describe groww-relay >/dev/null 2>&1; then
  RELAY_SECRET="$SECRET" PORT=${port} HOST=${bind} pm2 restart groww-relay --update-env >/dev/null
  echo "restarted groww-relay"
else
  RELAY_SECRET="$SECRET" PORT=${port} HOST=${bind} pm2 start ${REMOTE_FILE} --name groww-relay >/dev/null
  echo "started groww-relay"
fi
pm2 save >/dev/null
sleep 2
${probeScript({ secret, port })}`
}

// Read-only checks, run on the VM.
export function probeScript({ secret, port }) {
  return `SECRET='${secret}'
echo "--- pm2"
pm2 jlist | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{for(const p of JSON.parse(s))console.log(' ',p.name.padEnd(14),p.pm2_env.status.padEnd(8),'restarts',p.pm2_env.restart_time)}catch(e){console.log('  pm2 list unreadable')}})"
echo "--- relay health (from the VM)"
curl -s --max-time 5 http://127.0.0.1:${port}/health || echo "  no answer on port ${port}"; echo
echo "--- without the secret (expect 403)"
curl -s -o /dev/null -w '  HTTP %{http_code}\\n' --max-time 5 http://127.0.0.1:${port}/v1/order/list || true
echo "--- through the relay to Groww with a fake token (Groww's own answer, from this VM's IP)"
printf 'x-relay-secret: %s\\n' "$SECRET" | curl -s --max-time 15 -w '\\n  HTTP %{http_code}\\n' -H @- -H 'Authorization: Bearer probe' -H 'X-API-VERSION: 1.0' 'http://127.0.0.1:${port}/v1/live-data/ltp?segment=CASH&exchange_symbols=NSE_RELIANCE' || echo "  relay could not reach Groww"
echo "--- upstox-relay (port 3000) untouched"
curl -s -o /dev/null -w '  HTTP %{http_code} (403 = alive, it wants its own secret)\\n' --max-time 5 http://127.0.0.1:3000/ || echo "  no answer on port 3000"`
}

async function main() {
  try {
    try {
      process.loadEnvFile(join(ROOT, '.env')) // Node 20.12+; variables already set in the shell win
    } catch {
      // no .env file: use the shell environment
    }
    const cfg = readConfig(process.env)
    const target = `${cfg.host}`
    if (process.argv.includes('--status')) {
      await run('ssh', [...sshArgs(cfg), target, 'bash -s'], { input: probeScript(cfg) })
      return
    }
    console.log(`Uploading ${LOCAL_FILE} to ${target}:~/${REMOTE_FILE} ...`)
    await run('scp', [...sshArgs(cfg), LOCAL_FILE, `${target}:${REMOTE_TEMP}`])
    await run('ssh', [...sshArgs(cfg), target, 'bash -s'], { input: deployScript(cfg) })
    console.log('\nDone. The relay listens on ' + `${cfg.bind}:${cfg.port}` + ' on the VM. Put an HTTPS proxy in front of it, then set GROWW_RELAY_URL in Vercel.')
  } catch (err) {
    console.error(`Error: ${err.message}`)
    process.exit(1)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
