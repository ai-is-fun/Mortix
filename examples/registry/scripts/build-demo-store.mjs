import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const registryRoot = path.resolve(__dirname, '..')
const examplesRoot = path.resolve(registryRoot, '..')
const outDir = path.join(registryRoot, 'dist')

const SOURCES = [
  {
    sourceDist: path.join(examplesRoot, 'app-notes', 'dist'),
    tags: ['笔记', '效率', 'Markdown'],
  },
  {
    sourceDist: path.join(examplesRoot, 'app-pomodoro', 'dist'),
    tags: ['专注', '计时器', '番茄钟'],
  },
]

async function main() {
  await fs.rm(outDir, { recursive: true, force: true })
  await fs.mkdir(path.join(outDir, 'apps'), { recursive: true })

  const registryApps = []

  for (const item of SOURCES) {
    const manifestPath = path.join(item.sourceDist, 'mortix-manifest.json')
    const raw = await fs.readFile(manifestPath, 'utf8')
    const manifest = JSON.parse(raw)

    const targetDir = path.join(outDir, 'apps', manifest.id)
    await fs.cp(item.sourceDist, targetDir, { recursive: true })

    const primaryIcon = manifest.icons?.[0]?.src
    registryApps.push({
      id: manifest.id,
      name: manifest.name,
      shortName: manifest.shortName,
      version: manifest.version,
      description: manifest.description,
      author: manifest.author,
      themeColor: manifest.themeColor,
      tags: item.tags,
      manifestUrl: `./apps/${manifest.id}/mortix-manifest.json`,
      iconUrl: primaryIcon ? `./apps/${manifest.id}/${primaryIcon}` : undefined,
    })
  }

  const registryIndex = {
    schemaVersion: 1,
    name: 'Mortix 官方示例商店',
    description: '本地 CORS 静态应用商店源，包含 Vue 3 + Vite 示例离线应用。',
    updatedAt: new Date().toISOString(),
    apps: registryApps,
  }

  await fs.writeFile(
    path.join(outDir, 'registry.json'),
    `${JSON.stringify(registryIndex, null, 2)}\n`,
    'utf8',
  )

  console.log(`[Demo Store] Built ${registryApps.length} apps into ${outDir}`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
