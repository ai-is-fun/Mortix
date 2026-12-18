import vue from '@vitejs/plugin-vue'
import { mortixAppPlugin } from '@mortix/sdk/vite'
import { defineConfig } from 'vite'
import pkg from './package.json'

export default defineConfig({
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  plugins: [
    vue(),
    mortixAppPlugin({
      id: 'quick-notes',
      name: '轻笔记',
      shortName: '轻笔记',
      version: pkg.version,
      description: '支持本地存储、搜索置顶与 Markdown 导出的轻量笔记。',
      author: 'Mortix',
      themeColor: '#d97706',
      backgroundColor: '#fffdf8',
      tags: ['笔记', '效率'],
      icons: [
        {
          src: 'icons/icon-192.png',
          sizes: '192x192',
          type: 'image/png',
          purpose: 'any',
        },
        {
          src: 'icons/icon-512.png',
          sizes: '512x512',
          type: 'image/png',
          purpose: 'any',
        },
      ],
      permissions: ['storage', 'notify', 'sync'],
    }),
  ],
})
