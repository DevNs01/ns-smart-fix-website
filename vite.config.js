import { resolve } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    // Use fresh URLs for bundles that browsers previously saw under /assets.
    assetsDir: 'static',
    rollupOptions: {
      input: {
        website: resolve(import.meta.dirname, 'index.html'),
        admin: resolve(import.meta.dirname, 'admin.html')
      }
    }
  }
});

