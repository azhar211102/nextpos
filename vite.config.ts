import path from 'node:path'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

// NEXTPOS_DEMO=1 memaksa mode demo lokal (tanpa Supabase) walau .env.local terisi — dipakai oleh uji E2E demo.
const demo = process.env.NEXTPOS_DEMO === '1'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@': path.resolve(__dirname, './src') },
    dedupe: ['react', 'react-dom', 'react-router', 'react-router-dom'],
  },
  define: demo
    ? { 'import.meta.env.VITE_SUPABASE_URL': '""', 'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY': '""' }
    : {},
  server: { port: 5173 },
})
