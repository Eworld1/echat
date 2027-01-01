import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { openSourceLicences } from './scripts/vite-open-source-licences.mjs';

/** Absolute site address for the link-preview tags in index.html (WhatsApp needs absolute image URLs). */
const SITE_URL = `https://${(process.env.VERCEL_PROJECT_PRODUCTION_URL || 'echat-ivory.vercel.app').replace(/^https?:\/\//, '')}`;
const siteUrlInHtml = (): Plugin => ({ name: 'echat-site-url', transformIndexHtml: html => html.replaceAll('__SITE_URL__', SITE_URL) });

export default defineConfig({
  plugins: [react(), tailwindcss(), siteUrlInHtml(), openSourceLicences()],
  // Settings > Help > App information: which build this is (date + Vercel commit, never secrets).
  define: {
    __ECHAT_BUILD__: JSON.stringify({ version: process.env.npm_package_version || '1.0.0', builtAt: new Date().toISOString().slice(0, 10), commit: String(process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 7) }),
  },
  // NEXT_PUBLIC_* too, so the Cloudinary settings already in Vercel (NEXT_PUBLIC_CLOUDINARY_*) reach the app.
  envPrefix: ['VITE_', 'NEXT_PUBLIC_'],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, '.'),
    },
  },
  server: {
    port: 5173,
    host: true,
  },
  preview: {
    port: 5173,
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      // Two apps from one build: eChat (index.html) and eChat Messenger (messenger.html → /messenger).
      input: {
        main: path.resolve(import.meta.dirname, 'index.html'),
        messenger: path.resolve(import.meta.dirname, 'messenger.html'),
        // Echat Chat as its own installable app at /chat (its own manifest, icon and worker).
        chat: path.resolve(import.meta.dirname, 'chat.html'),
      },
      output: {
        manualChunks(id: string) {
          if (!id.includes('node_modules')) return undefined;
          if (/node_modules\/(react|react-dom|scheduler)\//.test(id)) return 'react';
          if (id.includes('/firebase/') || id.includes('/@firebase/')) return 'firebase';
          return undefined;
        },
      },
    },
  },
});
