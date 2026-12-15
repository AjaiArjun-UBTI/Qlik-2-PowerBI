import { spawn } from 'node:child_process'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const nodeExecutable = process.execPath
const viteEntry = path.join(rootDir, 'node_modules', 'vite', 'bin', 'vite.js')

const children = new Set()
let shuttingDown = false
let exitCode = 0
const backendTarget = await resolveBackendTarget()
const backendPort = backendTarget.port
const backendUrl = backendTarget.url
const reuseExistingBackend = backendTarget.reuse
const backend = reuseExistingBackend
  ? null
  : startProcess('server', nodeExecutable, ['server/index.mjs'], {
      PORT: backendPort,
    })
const frontend = startProcess('dev', nodeExecutable, [viteEntry, '--host', '127.0.0.1'], {
  VITE_API_BASE_URL: process.env.VITE_API_BASE_URL ?? backendUrl,
})

if (reuseExistingBackend) {
  console.log(`[server] reusing existing backend at ${backendUrl}`)
} else {
  console.log(`[server] starting backend at ${backendUrl}`)
}

if (backend) {
  children.add(backend)
}
children.add(frontend)

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    shutdown(0)
  })
}

function startProcess(name, command, args, extraEnv = {}) {
  const child = spawn(command, args, {
    cwd: rootDir,
    stdio: 'inherit',
    env: {
      ...process.env,
      ...extraEnv,
    },
  })

  child.on('error', (error) => {
    console.error(`[${name}]`, error)
    shutdown(1)
  })

  child.on('exit', (code, signal) => {
    const normalizedCode = typeof code === 'number' ? code : signal ? 1 : 0

    if (!shuttingDown) {
      if (normalizedCode !== 0) {
        console.error(`[${name}] exited with code ${normalizedCode}${signal ? ` (signal: ${signal})` : ''}`)
      }

      shutdown(normalizedCode)
    }
  })

  return child
}

function shutdown(code) {
  if (shuttingDown) {
    return
  }

  shuttingDown = true
  exitCode = code

  for (const child of children) {
    terminateChild(child)
  }

  setTimeout(() => {
    process.exit(exitCode)
  }, 250).unref()
}

function terminateChild(child) {
  if (!child || child.killed || child.exitCode !== null) {
    return
  }

  if (process.platform === 'win32') {
    const taskkill = spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], {
      stdio: 'ignore',
      windowsHide: true,
    })

    taskkill.on('exit', () => {
      child.kill()
    })

    return
  }

  child.kill('SIGTERM')
}

async function resolveBackendTarget() {
  // Always start this website's OWN backend on the first free port (starting at
  // 4000). We deliberately do NOT reuse a backend already listening on 4000:
  // another running website exposes the same /api/health + /api/qlik/apps
  // endpoints, so "reusing" it would silently point this frontend at a
  // different app's server. Giving every instance its own dedicated port lets
  // two or more websites run simultaneously and independently. Honour an
  // explicit PORT override if the caller set one.
  const explicitPort = Number((process.env.PORT ?? '').trim())
  const startPort = Number.isFinite(explicitPort) && explicitPort > 0 ? explicitPort : 4000

  const availablePort = await findAvailablePort(startPort)

  return {
    reuse: false,
    port: String(availablePort),
    url: `http://localhost:${availablePort}`,
  }
}

async function findAvailablePort(startPort) {
  let port = startPort

  while (!(await isPortAvailable(port))) {
    port += 1
  }

  return port
}

function isPortAvailable(port) {
  return new Promise((resolve) => {
    const server = net.createServer()

    server.once('error', () => {
      resolve(false)
    })

    server.once('listening', () => {
      server.close(() => resolve(true))
    })

    // Bind the same way the Express backend does (app.listen(port) with no host
    // binds to all interfaces / "::"). Probing only 127.0.0.1 here would report
    // 4000 as free when another instance already holds ":::4000", so the backend
    // would then crash with EADDRINUSE. Binding without a host keeps this probe
    // consistent with the real server bind so we correctly skip to the next port.
    server.listen(port)
  })
}