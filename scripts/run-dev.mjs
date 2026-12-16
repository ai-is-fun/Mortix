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

console.log('[Mortix] Building demo store before starting dev servers...')
const buildProc = spawn('pnpm', ['--filter', '@mortix/sdk', 'build'], {
  cwd: rootDir,
  stdio: 'inherit',
})

buildProc.on('exit', (code) => {
  if (code !== 0) {
    process.exit(code ?? 1)
  }

  const buildExamples = spawn(
    'pnpm',
    ['--filter', '@mortix/example-notes', '--filter', '@mortix/example-pomodoro', 'build'],
    { cwd: rootDir, stdio: 'inherit' },
  )

  buildExamples.on('exit', (exCode) => {
    if (exCode !== 0) {
      process.exit(exCode ?? 1)
    }

    const buildRegistry = spawn('node', ['examples/registry/scripts/build-demo-store.mjs'], {
      cwd: rootDir,
      stdio: 'inherit',
    })

    buildRegistry.on('exit', (regCode) => {
      if (regCode !== 0) {
        process.exit(regCode ?? 1)
      }

      const storeProc = launch('demo-store', 'node', ['examples/registry/scripts/serve-demo-store.mjs'])
      const shellProc = launch('mortix-shell', 'pnpm', ['--filter', '@mortix/shell', 'dev'])

      const shutdown = (sig) => {
        storeProc.kill(sig)
        shellProc.kill(sig)
        process.exit(0)
      }

      process.on('SIGINT', () => shutdown('SIGINT'))
      process.on('SIGTERM', () => shutdown('SIGTERM'))
    })
  })
})
