import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { build as esbuild } from 'esbuild'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import pkg from './package.json'

const shellRoot = path.dirname(fileURLToPath(import.meta.url))
const sdkClientEntry = path.resolve(shellRoot, '../../packages/sdk/src/client.ts')

async function buildMortixRuntimeScript(): Promise<string> {
  const importPath = path.relative(shellRoot, sdkClientEntry).split(path.sep).join('/')
  const specifier = importPath.startsWith('.') ? importPath : `./${importPath}`
  const result = await esbuild({
    stdin: {
      contents: `
import { createMortixApp } from ${JSON.stringify(specifier)};
const existing = window.Mortix || window.mortix;
if (existing) {
  window.Mortix = existing;
  window.mortix = existing;
} else {
  const script = document.currentScript;
  const match = /(?:^|\\/)p\\/([a-z0-9][a-z0-9-]{1,48})(?:\\/|$)/.exec(window.location.pathname || '');
  const appId =
    (script && script.dataset && script.dataset.appId) ||
    (match && match[1]) ||
    undefined;
  const runtime = createMortixApp({ appId });
  window.Mortix = runtime;
  window.mortix = runtime;
}
`,
      resolveDir: shellRoot,
      loader: 'ts',
      sourcefile: 'mortix-runtime.ts',
    },
    bundle: true,
    write: false,
    format: 'iife',
    minify: true,
    target: 'es2020',
    platform: 'browser',
    define: {
      __MORTIX_RUNTIME_VERSION__: JSON.stringify(pkg.version),
    },
  })
  return result.outputFiles[0]?.text ?? ''
}

async function collectDistFiles(dir: string, baseDir: string, acc: string[] = []): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    const rel = path.relative(baseDir, full).split(path.sep).join('/')
    if (entry.isDirectory()) {
      await collectDistFiles(full, baseDir, acc)
    } else if (entry.isFile()) {
      if (
        rel === 'sw.js' ||
        rel === '_headers' ||
        rel === '_redirects' ||
        rel === '404.html' ||
        rel.endsWith('.map')
      ) {
        continue
      }
      acc.push(rel)
    }
  }
  return acc
}

async function serve404Html(
  htmlPath: string,
  req: IncomingMessage,
  res: ServerResponse,
  next: (err?: unknown) => void,
): Promise<void> {
  try {
    const content = await fs.readFile(htmlPath)
    res.statusCode = 404
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Length', String(content.byteLength))
    if (req.method === 'HEAD') {
      res.end()
    } else {
      res.end(content)
    }
  } catch (err) {
    next(err)
  }
}

function resolveHomeMode(raw: string | undefined): 'intro' | 'apps' {
  return raw === 'my' || raw === 'apps' ? 'apps' : 'intro'
}

function mortixShellSwPlugin(buildId: string, homeMode: 'intro' | 'apps'): Plugin {
  const swEntry = path.resolve(shellRoot, 'src/sw/sw.ts')
  let outDir = path.resolve(shellRoot, 'dist')

  return {
    name: 'mortix-shell-sw',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir)
    },
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        return html.replace(/ crossorigin(?=[ >])/g, '')
      },
    },
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const rawUrl = req.url ?? '/'
        const [pathname, search = ''] = rawUrl.split('?')
        const qs = search ? `?${search}` : ''

        if (pathname === '/sw.js') {
          try {
            const runtimeJs = await buildMortixRuntimeScript()
            const result = await esbuild({
              entryPoints: [swEntry],
              bundle: true,
              write: false,
              format: 'esm',
              target: 'es2022',
              define: {
                __MORTIX_SHELL_VERSION__: JSON.stringify('dev'),
                __MORTIX_APP_VERSION__: JSON.stringify(pkg.version),
                __MORTIX_BUILD_ID__: JSON.stringify('dev'),
                __MORTIX_PRECACHE_URLS__: JSON.stringify([]),
                __MORTIX_RUNTIME_JS__: JSON.stringify(runtimeJs),
                __MORTIX_HOME_MODE__: JSON.stringify(homeMode),
              },
            })
            const code = result.outputFiles[0]?.text ?? ''
            res.statusCode = 200
            res.setHeader('Content-Type', 'application/javascript; charset=utf-8')
            res.setHeader('Cache-Control', 'no-store')
            res.end(code)
          } catch (err) {
            next(err)
          }
          return
        }

        if (pathname === '/p' || pathname === '/p/') {
          res.statusCode = 302
          res.setHeader('Location', `/apps/${qs}`)
          res.end()
          return
        }

        if (pathname.startsWith('/p/')) {
          await serve404Html(path.join(shellRoot, 'public', '404.html'), req, res, next)
          return
        }

        if (pathname === '/apps') {
          res.statusCode = 302
          res.setHeader('Location', `/apps/${qs}`)
          res.end()
          return
        }

        const routeAssetMatch = pathname.match(
          /^\/apps\/(favicon\.svg|shell-manifest\.webmanifest|icons\/.+)$/,
        )
        if (routeAssetMatch) {
          req.url = `/${routeAssetMatch[1]}${qs}`
        } else if (pathname === '/apps/' || pathname === '/apps/index.html') {
          req.url = `/index.html${qs}`
        }

        next()
      })
    },
    configurePreviewServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const rawUrl = req.url ?? '/'
        const [pathname, search = ''] = rawUrl.split('?')
        const qs = search ? `?${search}` : ''

        if (pathname === '/apps') {
          res.statusCode = 302
          res.setHeader('Location', `/apps/${qs}`)
          res.end()
          return
        }

        if (pathname === '/p' || pathname === '/p/') {
          res.statusCode = 302
          res.setHeader('Location', `/apps/${qs}`)
          res.end()
          return
        }

        if (pathname.startsWith('/p/')) {
          await serve404Html(path.join(outDir, '404.html'), req, res, next)
          return
        }

        next()
      })
    },
    async closeBundle() {
      const rootIndexPath = path.join(outDir, 'index.html')

      const builtHtml = await fs.readFile(rootIndexPath, 'utf8')
      const nestedHtml = builtHtml.replace(
        /(href|src)=["']\.\/(assets\/|icons\/|favicon\.svg|shell-manifest\.webmanifest)/g,
        '$1="../$2',
      )

      for (const routeDir of ['apps']) {
        const dir = path.join(outDir, routeDir)
        await fs.mkdir(dir, { recursive: true })
        await fs.writeFile(path.join(dir, 'index.html'), nestedHtml, 'utf8')
      }

      const files = (await collectDistFiles(outDir, outDir)).sort()
      const precacheUrls = Array.from(
        new Set([
          ...(homeMode === 'apps' ? [''] : []),
          'apps/',
          ...files.filter(
            (rel) =>
              rel !== 'index.html' &&
              rel !== 'apps/index.html' &&
              !rel.startsWith('store/'),
          ),
        ]),
      )

      const hash = createHash('sha256')
      for (const rel of files) {
        const buf = await fs.readFile(path.join(outDir, rel))
        hash.update(rel)
        hash.update(buf)
      }
      const shellVersion = `${pkg.version}-${hash.digest('hex').slice(0, 10)}`

      const runtimeJs = await buildMortixRuntimeScript()
      const runtimeSha256 = createHash('sha256').update(runtimeJs).digest('hex')
      let sourceCommit = process.env.GITHUB_SHA?.trim() || ''
      if (!sourceCommit) {
        try {
          sourceCommit = execSync('git rev-parse HEAD', {
            cwd: shellRoot,
            stdio: ['ignore', 'pipe', 'ignore'],
          })
            .toString()
            .trim()
        } catch {
          sourceCommit = 'unknown'
        }
      }
      const hostVersionInfo = {
        name: pkg.name,
        version: pkg.version,
        buildId,
        shellVersion,
        runtimeVersion: pkg.version,
        runtimeSha256,
        sourceCommit,
        builtAt: new Date().toISOString(),
      }
      await fs.writeFile(
        path.join(outDir, 'host-version.json'),
        `${JSON.stringify(hostVersionInfo, null, 2)}\n`,
        'utf8',
      )

      await esbuild({
        entryPoints: [swEntry],
        outfile: path.join(outDir, 'sw.js'),
        bundle: true,
        minify: true,
        format: 'esm',
        target: 'es2022',
        define: {
          __MORTIX_SHELL_VERSION__: JSON.stringify(shellVersion),
          __MORTIX_APP_VERSION__: JSON.stringify(pkg.version),
          __MORTIX_BUILD_ID__: JSON.stringify(buildId),
          __MORTIX_PRECACHE_URLS__: JSON.stringify(precacheUrls),
          __MORTIX_RUNTIME_JS__: JSON.stringify(runtimeJs),
          __MORTIX_HOME_MODE__: JSON.stringify(homeMode),
        },
      })
    },
  }
}

export default defineConfig(({ command, mode }) => {
  const buildId = command === 'build' ? `${pkg.version}-${Date.now().toString(36)}` : 'dev'
  const env = loadEnv(mode, shellRoot, '')
  const homeMode = resolveHomeMode(env.VITE_HOME_MODE)

  return {
    base: './',
    define: {
      __MORTIX_APP_VERSION__: JSON.stringify(pkg.version),
      __MORTIX_BUILD_ID__: JSON.stringify(buildId),
    },
    plugins: [vue(), mortixShellSwPlugin(buildId, homeMode)],
    server: {
      host: true,
      port: 5173,
      strictPort: true,
      allowedHosts: true,
    },
    preview: {
      host: true,
      port: 4173,
      strictPort: true,
      allowedHosts: true,
    },
  }
})
