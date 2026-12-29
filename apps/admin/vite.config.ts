import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The built panel is served by the API at /admin, so assets use that base path.
// In development, API calls are proxied to the NestJS server on port 4000.
export default defineConfig({
  base: '/admin/',
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/admin/api': 'http://localhost:4000', '/api/v1/avatar': 'http://localhost:4000', '/api/v1/s/': 'http://localhost:4000' },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        // Libraries in their own files: they change far less often than the panel, so browsers keep them cached
        // across deployments, and pages load in parallel with them.
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (/[\\/]node_modules[\\/](katex|mathlive)[\\/]/.test(id)) return 'vendor-math';
          if (/[\\/]node_modules[\\/](@mui|@emotion)[\\/]/.test(id)) return 'vendor-mui';
          if (/[\\/]node_modules[\\/](react-admin|ra-[^/\\]+)[\\/]/.test(id)) return 'vendor-react-admin';
          if (/[\\/]node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/.test(id)) return 'vendor-react';
          return undefined;
        },
      },
    },
  },
});
