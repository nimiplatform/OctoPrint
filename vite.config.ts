import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const repoRoot = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig(({ mode }) => {
  const isWebCarrier =
    mode === 'web' || mode === 'web-release' || process.env.NIMI_APP_CARRIER === 'web';
  const outDir = path.resolve(repoRoot, isWebCarrier ? 'dist-web' : 'dist/renderer');

  return {
    root: repoRoot,
    base: isWebCarrier ? '/' : './',
    plugins: [
      nimiAppVitePlugin({
        root: repoRoot,
        ...(isWebCarrier ? { env: { NIMI_APP_CARRIER: 'web' } } : {}),
      }),
      tailwindcss(),
      react(),
    ],
    resolve: {
      alias: {
        '@': path.resolve(repoRoot, 'src'),
      },
    },
    build: {
      outDir,
      emptyOutDir: true,
      sourcemap: false,
      minify: true,
    },
    server: {
      host: '127.0.0.1',
      port: 4491,
      strictPort: true,
    },
  };
});
