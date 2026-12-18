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
      id: 'focus-timer',
      name: '番茄专注',
      shortName: '番茄专注',
      version: pkg.version,
      description: '极简专注计时器，提供环形倒计时、提示音与每日专注记录。',
      author: 'Mortix',
      themeColor: '#dc2626',
      backgroundColor: '#fef2f2',
      tags: ['专注', '计时'],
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
