import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import posts from './plugins/posts'

export default defineConfig({
  plugins: [react(), tailwindcss(), posts()],
  base: '/',
})
