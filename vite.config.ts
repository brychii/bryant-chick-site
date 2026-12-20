import { resolve } from 'node:path'
import { defineConfig } from 'vite'

// Two pages: the site itself and its accessibility report.
export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        accessibility: resolve(import.meta.dirname, 'accessibility.html'),
      },
    },
  },
})
