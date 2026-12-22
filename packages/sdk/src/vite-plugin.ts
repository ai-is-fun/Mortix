import fs from 'node:fs/promises'
import path from 'node:path'
import type { Plugin, ResolvedConfig } from 'vite'
import { MORTIX_DEFAULT_MANIFEST_FILE } from './protocol.js'
import type { MortixAppIcon, MortixAppManifest, MortixPermission } from './types.js'
import { isSafeRelativePath, isValidAppId, validateAppManifest } from './validation.js'

export interface MortixAppPluginOptions {
  id: string
  name: string
  shortName?: string
  version: string
  description: string
  author?: string
  themeColor?: string
  backgroundColor?: string
  tags?: string[]
  entry?: string
  icons: MortixAppIcon[]
  permissions?: MortixPermission[]
  minHostVersion?: string
  forceUpdate?: boolean
}

async function collectFiles(dir: string, rootDir: string, acc: string[] = []): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      await collectFiles(fullPath, rootDir, acc)
    } else if (entry.isFile()) {
      const rel = path.relative(rootDir, fullPath).split(path.sep).join('/')
      if (rel === MORTIX_DEFAULT_MANIFEST_FILE || rel.endsWith('.map')) {
        continue
      }
      acc.push(rel)
    }
  }
  return acc
}

export function mortixAppPlugin(options: MortixAppPluginOptions): Plugin {
  let resolvedConfig: ResolvedConfig | null = null

  return {
    name: 'mortix-app-manifest',
    apply: 'build',
    configResolved(config) {
      resolvedConfig = config
    },
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        return html.replace(/ crossorigin(?=[ >])/g, '')
      },
    },
    async closeBundle() {
      if (!resolvedConfig) {
        throw new Error('[mortixAppPlugin] configResolved was not called')
      }
      if (!isValidAppId(options.id)) {
        throw new Error(`[mortixAppPlugin] Invalid app id: "${options.id}"`)
      }

      const outDir = path.resolve(resolvedConfig.root, resolvedConfig.build.outDir)
      const entry = options.entry ?? 'index.html'
      if (!isSafeRelativePath(entry)) {
        throw new Error(`[mortixAppPlugin] Invalid entry path: "${entry}"`)
      }

      const files = (await collectFiles(outDir, outDir)).sort()
      if (!files.includes(entry)) {
        throw new Error(`[mortixAppPlugin] Entry file "${entry}" not found in build output "${outDir}"`)
      }

      for (const icon of options.icons) {
        if (!isSafeRelativePath(icon.src)) {
          throw new Error(`[mortixAppPlugin] Invalid icon path: "${icon.src}"`)
        }
        if (!files.includes(icon.src)) {
          throw new Error(`[mortixAppPlugin] Icon file "${icon.src}" not found in build output "${outDir}"`)
        }
      }

      const rawManifest: MortixAppManifest = {
        schemaVersion: 1,
        id: options.id,
        name: options.name,
        shortName: options.shortName,
        version: options.version,
        description: options.description,
        author: options.author,
        themeColor: options.themeColor,
        backgroundColor: options.backgroundColor,
        tags: options.tags,
        entry,
        icons: options.icons,
        files,
        permissions: options.permissions,
        minHostVersion: options.minHostVersion,
        forceUpdate: options.forceUpdate,
      }

      const validated = validateAppManifest(rawManifest)
      const manifestOutPath = path.join(outDir, MORTIX_DEFAULT_MANIFEST_FILE)
      await fs.writeFile(manifestOutPath, `${JSON.stringify(validated, null, 2)}\n`, 'utf8')
    },
  }
}
