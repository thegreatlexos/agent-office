import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const apiPort = process.env.AO_PORT ?? '4317';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: Number(process.env.AO_WEB_PORT ?? 5173),
    strictPort: true,
    // Open it as http://agent-office.localhost:5173 (any *.localhost name points to this machine).
    // or as http://agent-office once it is in /etc/hosts (see README).
    allowedHosts: ['agent-office.localhost', 'agent-office'],
    proxy: {
      '/api': `http://127.0.0.1:${apiPort}`,
      '/ws': { target: `ws://127.0.0.1:${apiPort}`, ws: true },
    },
  },
});
