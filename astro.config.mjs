// @ts-check
import { defineConfig } from 'astro/config';
import node from '@astrojs/node';

const site = process.env.PUBLIC_SITE_URL || 'http://localhost:4321';

export default defineConfig({
  site,
  output: 'server',
  adapter: node({ mode: 'standalone' }),
  server: {
    host: process.env.HOST || '0.0.0.0',
    port: Number(process.env.PORT || process.env.SERVER_PORT || 4321),
  },
  // never prefetch links: on the download page every link is a whole file
  prefetch: false,
  compressHTML: true,
  build: { inlineStylesheets: 'always' },
  devToolbar: { enabled: false },
  vite: {
    optimizeDeps: { include: ['uqr'] },
    build: {
      cssMinify: 'lightningcss',
      target: 'es2022',
      rollupOptions: {
        output: { manualChunks: undefined },
      },
    },
    ssr: {
      // keep these out of the SSR bundle: they ship native/CJS bits
      external: ['mongodb', 'archiver'],
    },
  },
});
