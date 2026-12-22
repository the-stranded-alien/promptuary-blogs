import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import posts from './plugins/posts'

export default defineConfig({
  plugins: [react(), tailwindcss(), posts()],
  base: '/',
  build: {
    rollupOptions: {
      output: {
        // Post bodies get their own folder: the offline copy treats them differently
        chunkFileNames: (chunk) => (chunk.facadeModuleId?.includes('/content/posts/') ? 'assets/posts/[name]-[hash].js' : 'assets/[name]-[hash].js'),
      },
    },
  },
})
