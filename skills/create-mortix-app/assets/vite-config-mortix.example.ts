/**
 * Vite 双模式配置示例：普通构建保持原部署，`vite build --mode mortix` 产出 Mortix 子应用。
 *
 * 使用方式：
 *   1. 复制到项目根目录作为 vite.config.ts 并替换应用元数据 / 目录 / alias；
 *   2. 把 ../../build/mortix/plugin.ts（即 assets/vite-plugin-mortix.ts）复制到 ./build/mortix/plugin.ts；
 *   3. 把 assets/mortix-client.ts 复制到 src/lib/mortix-client.ts，并实现 src/lib/host.ts / host.mortix.ts；
 *   4. package.json 增加脚本：
 *        "build:mortix": "vite build --mode mortix",
 *        "validate:mortix": "node scripts/validate-mortix.mjs dist --strict"
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'
import { mortixAppPlugin } from './build/mortix/plugin.ts'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version: string
}

/** Mortix 子应用 id：发布后不可变更，必须与运行时 createMortixApp({ appId }) 完全一致 */
const MORTIX_APP_ID = 'my-tool'

/**
 * 清理原 PWA 入口 HTML 中 Mortix 不需要的标签。
 * 宿主会在 /p/<appId>/ 下动态注入 <base> 与 manifest，原标签应移除以免指向不存在的文件。
 */
function mortixHtml(): Plugin {
  return {
    name: 'app:mortix-html',
    apply: 'build',
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        return html
          .replace(/\s*<link\s+rel=["']manifest["'][^>]*>\s*/gi, '\n')
          .replace(/\s*<base\b[^>]*>\s*/gi, '\n')
      }
    }
  }
}

export default defineConfig(({ mode }) => {
  const mortix = mode === 'mortix'

  return {
    // Mortix 子应用托管在 /p/<appId>/，必须相对路径；普通构建保持原值
    base: mortix ? './' : '/',
    define: {
      __MORTIX__: JSON.stringify(mortix),
      __APP_VERSION__: JSON.stringify(pkg.version),
      // 若应用依赖后端 API：Mortix 产物不能假设同源，注入线上 HTTPS 默认地址
      __DEFAULT_API_URL__: JSON.stringify(mortix ? 'https://api.example.com' : '')
    },
    plugins: [
      vue(),
      ...(mortix
        ? [
            mortixHtml(),
            mortixAppPlugin({
              id: MORTIX_APP_ID,
              name: '应用名称',
              shortName: '应用名称',
              version: pkg.version,
              description: '一句话说明这个工具能做什么。',
              author: 'Your Name',
              themeColor: '#2563eb',
              backgroundColor: '#f9fafb',
              icons: [
                { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
                { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' }
              ],
              permissions: ['storage', 'notify']
            })
          ]
        : [
            // 普通构建的插件（例如自有 PWA / Service Worker 插件）放在这里，
            // 避免被打进 Mortix 产物。
          ])
    ],
    resolve: {
      alias: [
        // 文件级替换宿主桥接层：普通构建用 localStorage，Mortix 构建走 mortix.storage / 主题 / 通知。
        // 不要用运行时 if (__MORTIX__)，否则普通包会混入 SDK、Mortix 包会残留 localStorage.setItem。
        ...(mortix
          ? [
              {
                find: '@/lib/host',
                replacement: fileURLToPath(new URL('./src/lib/host.mortix.ts', import.meta.url))
              }
            ]
          : []),
        { find: '@', replacement: fileURLToPath(new URL('./src', import.meta.url)) }
      ]
    },
    build: {
      // 与普通部署目录分开，互不覆盖
      outDir: mortix ? 'dist' : 'dist-web',
      emptyOutDir: true
    }
  }
})
