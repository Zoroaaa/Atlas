/// <reference types="vitest" />
import { defineConfig, Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'path'
import fs from 'fs'

// 同一次构建共享的时间戳：写入前端构建号、version.json 与 SW 缓存版本
const BUILD_ID = String(Date.now())

// 构建时自动注入 SW 缓存版本号并产出 version.json（App 壳回前台据此判断是否已部署新版本）
function injectBuildMetadata(): Plugin {
  return {
    name: 'inject-build-metadata',
    closeBundle() {
      const distDir = path.resolve(__dirname, 'dist')
      if (!fs.existsSync(distDir)) return
      const swPath = path.join(distDir, 'sw.js')
      if (fs.existsSync(swPath)) {
        const content = fs.readFileSync(swPath, 'utf-8')
        const version = `v${BUILD_ID}`
        fs.writeFileSync(swPath, content.replace('__SW_CACHE_VERSION__', version))
        console.log(`[SW] 缓存版本已注入: ${version}`)
      }
      fs.writeFileSync(path.join(distDir, 'version.json'), JSON.stringify({ buildId: BUILD_ID }))
    }
  }
}

export default defineConfig({
  define: {
    __APP_BUILD_ID__: JSON.stringify(BUILD_ID),
  },
  plugins: [tailwindcss(), react(), injectBuildMetadata()],
  resolve: {
    alias: {
      // 工作区包 @codeseek/shared 的 node_modules 链接在部分环境下会失效，
      // 这里直接指向源码，保证类型检查与 dev 构建可解析。
      '@codeseek/shared/schemas/': path.resolve(__dirname, '../packages/shared/src/schemas/') + '/',
      '@codeseek/shared/schemas': path.resolve(__dirname, '../packages/shared/src/schemas/index.ts'),
      '@codeseek/shared/types': path.resolve(__dirname, '../packages/shared/src/types/index.ts'),
      '@codeseek/shared/utils': path.resolve(__dirname, '../packages/shared/src/utils/index.ts'),
      '@codeseek/shared': path.resolve(__dirname, '../packages/shared/src/index.ts'),
      '@': path.resolve(__dirname, './src'),
      '@components': path.resolve(__dirname, './src/components'),
      '@pages': path.resolve(__dirname, './src/pages'),
      '@services': path.resolve(__dirname, './src/services'),
      '@stores': path.resolve(__dirname, './src/stores'),
      '@utils': path.resolve(__dirname, './src/utils'),
      '@types': path.resolve(__dirname, './src/types'),
      '@hooks': path.resolve(__dirname, './src/hooks'),
      '@assets': path.resolve(__dirname, './src/assets')
    }
  },
  server: {
    port: 3000,
    proxy: {
      '/api': {
        target: 'http://localhost:8787',
        changeOrigin: true
      },
      // 站内代理与 API 同 Worker 托管；本地 dev 也要把 /proxy 转发给 wrangler
      '/proxy': {
        target: 'http://localhost:8787',
        changeOrigin: true
      }
    }
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    assetsDir: 'assets',
    rollupOptions: {
      output: {
        manualChunks: {
          vendor: ['react', 'react-dom', 'react-router-dom'],
          query: ['@tanstack/react-query', 'zustand'],
          i18n: ['i18next', 'react-i18next', 'i18next-browser-languagedetector'],
          ui: ['lucide-react', 'clsx']
        }
      }
    }
  },
  publicDir: 'public',
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
  }
})

