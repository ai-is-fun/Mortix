import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { build as esbuild } from 'esbuild'
import { defineConfig, type Plugin } from 'vite'
import pkg from './package.json'

const shellRoot = path.dirname(fileURLToPath(import.meta.url))

async function collectPrecacheFiles(dir: string, baseDir: string, acc: string[] = []): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    const rel = path.relative(baseDir, full).split(path.sep).join('/')
    if (entry.isDirectory()) {
      if (rel === 'store' || rel.startsWith('store/')) {
        continue
      }
      await collectPrecacheFiles(full, baseDir, acc)
    } else if (entry.isFile()) {
      if (
        rel === 'sw.js' ||
        rel === '_headers' ||
        rel === '_redirects' ||
        rel === '404.html' ||
        rel.startsWith('store/') ||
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

function mortixShellSwPlugin(buildId: string): Plugin {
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

        if (pathname === '/shell' || pathname.startsWith('/shell/')) {
          res.statusCode = 302
          res.setHeader('Location', `/my/${qs}`)
          res.end()
          return
        }

        if (pathname === '/p' || pathname === '/p/') {
          res.statusCode = 302
          res.setHeader('Location', `/my/${qs}`)
          res.end()
          return
        }

        if (pathname.startsWith('/p/')) {
          await serve404Html(path.join(shellRoot, 'public', '404.html'), req, res, next)
          return
        }

        if (pathname === '/my' || pathname === '/admin') {
          res.statusCode = 302
          res.setHeader('Location', `${pathname}/${qs}`)
          res.end()
          return
        }

        const routeAssetMatch = pathname.match(
          /^\/(?:my|admin)\/(favicon\.svg|shell-manifest\.webmanifest|icons\/.+)$/,
        )
        if (routeAssetMatch) {
          req.url = `/${routeAssetMatch[1]}${qs}`
        } else if (
          pathname === '/my/' ||
          pathname === '/admin/' ||
          pathname === '/my/index.html' ||
          pathname === '/admin/index.html'
        ) {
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

        if (pathname === '/shell' || pathname.startsWith('/shell/')) {
          res.statusCode = 302
          res.setHeader('Location', `/my/${qs}`)
          res.end()
          return
        }

        if (pathname === '/my' || pathname === '/admin') {
          res.statusCode = 302
          res.setHeader('Location', `${pathname}/${qs}`)
          res.end()
          return
        }

        if (pathname === '/p' || pathname === '/p/') {
          res.statusCode = 302
          res.setHeader('Location', `/my/${qs}`)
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

      for (const routeDir of ['my', 'admin']) {
        const dir = path.join(outDir, routeDir)
        await fs.mkdir(dir, { recursive: true })
        await fs.writeFile(path.join(dir, 'index.html'), nestedHtml, 'utf8')
      }

      const files = (await collectPrecacheFiles(outDir, outDir)).sort()
      const precacheUrls = Array.from(
        new Set([
          '',
          'my/',
          'admin/',
          ...files.filter(
            (rel) =>
              rel !== 'index.html' &&
              rel !== 'my/index.html' &&
              rel !== 'admin/index.html',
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
        },
      })
    },
  }
}

export default defineConfig(({ command }) => {
  const buildId = command === 'build' ? `${pkg.version}-${Date.now().toString(36)}` : 'dev'

  return {
    base: './',
    define: {
      __MORTIX_APP_VERSION__: JSON.stringify(pkg.version),
      __MORTIX_BUILD_ID__: JSON.stringify(buildId),
    },
    plugins: [vue(), mortixShellSwPlugin(buildId)],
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
