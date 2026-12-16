import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function launch(name, command, args, extraEnv = {}) {
  const child = spawn(command, args, {
    cwd: rootDir,
    stdio: 'inherit',
    env: { ...process.env, ...extraEnv },
  })
  child.on('exit', (code, signal) => {
    if (signal) return
    if (code && code !== 0) {
      console.error(`[${name}] exited with code ${code}`)
    }
  })
  return child
}

const storeProc = launch('demo-store', 'node', ['examples/registry/scripts/serve-demo-store.mjs'])
const shellProc = launch('mortix-shell-preview', 'pnpm', ['--filter', '@mortix/shell', 'preview'])

const shutdown = (sig) => {
  storeProc.kill(sig)
  shellProc.kill(sig)
  process.exit(0)
}

process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
