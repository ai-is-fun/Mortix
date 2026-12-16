import vue from '@vitejs/plugin-vue'
import { mortixAppPlugin } from '@mortix/sdk/vite'
import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  plugins: [
    vue(),
    mortixAppPlugin({
      id: 'quick-notes',
      name: '轻笔记',
      shortName: '轻笔记',
      version: '0.1.0',
      description: '支持离线存储、搜索置顶与 Markdown 导出的轻量本地笔记。',
      author: 'Mortix Examples',
      themeColor: '#d97706',
      backgroundColor: '#fffdf8',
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
      permissions: ['storage', 'notify'],
    }),
  ],
})
