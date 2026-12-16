import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { build as esbuild } from 'esbuild'
import { defineConfig, type Plugin } from 'vite'

const shellRoot = path.dirname(fileURLToPath(import.meta.url))

async function collectPrecacheFiles(dir: string, baseDir: string, acc: string[] = []): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      await collectPrecacheFiles(full, baseDir, acc)
    } else if (entry.isFile()) {
      const rel = `/${path.relative(baseDir, full).split(path.sep).join('/')}`
      if (rel === '/index.html' || rel === '/sw.js' || rel.endsWith('.map')) {
        continue
      }
      acc.push(rel)
    }
  }
  return acc
}

function mortixShellSwPlugin(): Plugin {
  const swEntry = path.resolve(shellRoot, 'src/sw/sw.ts')
  let outDir = path.resolve(shellRoot, 'dist')

  return {
    name: 'mortix-shell-sw',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir)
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

        if (pathname === '/' || pathname === '/shell') {
          res.statusCode = 302
          res.setHeader('Location', `/shell/${qs}`)
          res.end()
          return
        }

        if (pathname === '/shell/' || (pathname.startsWith('/shell/') && !pathname.includes('.'))) {
          req.url = `/index.html${qs}`
        }

        next()
      })
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url ?? '/'
        const [pathname, search = ''] = rawUrl.split('?')
        const qs = search ? `?${search}` : ''
        if (pathname === '/shell') {
          res.statusCode = 302
          res.setHeader('Location', `/shell/${qs}`)
          res.end()
          return
        }
        next()
      })
    },
    async closeBundle() {
      const rootIndexPath = path.join(outDir, 'index.html')
      const shellDir = path.join(outDir, 'shell')
      const shellIndexPath = path.join(shellDir, 'index.html')

      const builtHtml = await fs.readFile(rootIndexPath, 'utf8')
      await fs.mkdir(shellDir, { recursive: true })
      await fs.writeFile(shellIndexPath, builtHtml, 'utf8')

      const redirectHtml = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta http-equiv="refresh" content="0; url=./shell/" />
    <title>Mortix</title>
    <script>location.replace('./shell/' + location.search + location.hash);</script>
  </head>
  <body></body>
</html>
`
      await fs.writeFile(rootIndexPath, redirectHtml, 'utf8')

      const files = (await collectPrecacheFiles(outDir, outDir)).sort()
      const precacheUrls = Array.from(new Set(['/shell/', ...files]))

      const hash = createHash('sha256')
      for (const rel of files) {
        const buf = await fs.readFile(path.join(outDir, rel.slice(1)))
        hash.update(rel)
        hash.update(buf)
      }
      const shellVersion = hash.digest('hex').slice(0, 10)

      await esbuild({
        entryPoints: [swEntry],
        outfile: path.join(outDir, 'sw.js'),
        bundle: true,
        minify: true,
        format: 'esm',
        target: 'es2022',
        define: {
          __MORTIX_SHELL_VERSION__: JSON.stringify(shellVersion),
          __MORTIX_PRECACHE_URLS__: JSON.stringify(precacheUrls),
        },
      })
    },
  }
}

export default defineConfig({
  base: '/',
  plugins: [vue(), mortixShellSwPlugin()],
  server: {
    port: 5173,
    strictPort: true,
  },
  preview: {
    port: 4173,
    strictPort: true,
  },
})
