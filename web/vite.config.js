import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5350,
    host: true, // listen on the LAN so phones/tablets on the same Wi-Fi can connect
    proxy: {
      // Generous timeouts: in local dev the API talks to the database over an
      // SSH tunnel, so a large write (e.g. an audio interview answer) can take
      // several seconds. Without this the proxy would give up and return 502.
      '/api': {
        target: 'http://localhost:4330',
        timeout: 120000,
        proxyTimeout: 120000,
      },
    },
  },
})
