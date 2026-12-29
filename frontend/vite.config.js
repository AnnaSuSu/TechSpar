import { defineConfig } from 'vite'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig(() => {
  const apiTarget = process.env.TECHSPAR_API_TARGET || 'http://localhost:8000'
  const rootDir = fileURLToPath(new URL('..', import.meta.url))
  const customCloudEntry = process.env.TECHSPAR_CLOUD_WEB_ENTRY?.trim()
  const cloudExtensionPath = customCloudEntry
    ? resolve(customCloudEntry)
    : fileURLToPath(new URL('./src/cloud-slots.ts', import.meta.url))

  return {
    // 仓库根目录的 .env 同时驱动后端与前端构建，省掉再维护一份 frontend/.env
    envDir: rootDir,
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
        '@cloud-extension': cloudExtensionPath,
      },
    },
    server: {
      fs: customCloudEntry ? { allow: [rootDir, dirname(cloudExtensionPath)] } : undefined,
      proxy: {
        '/api': apiTarget,
        '/ws': {
          target: apiTarget,
          ws: true,
        },
      },
    },
  }
})
