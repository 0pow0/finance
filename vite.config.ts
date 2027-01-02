/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import pkg from './package.json' with { type: 'json' };
import { ART_HOSTS } from './src/lib/cardart.ts';

// Strict Content Security Policy for the production build: the app may only load its own files
// and the banks' pictures of cards, and talk to GitHub's API (for encrypted sync). No third-party scripts, no inline scripts.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  `img-src 'self' data: blob: ${ART_HOSTS.join(' ')}`,
  "connect-src 'self' https://api.github.com",
  "manifest-src 'self'",
  "worker-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

function cspPlugin(): Plugin {
  return {
    name: 'inject-csp',
    apply: 'build',
    transformIndexHtml: (html) =>
      html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`),
  };
}

/** The first paint waits for the app, which knows if this phone is set to light or dark. Otherwise it could flash in the other one. */
function firstPaintPlugin(): Plugin {
  return {
    name: 'first-paint',
    apply: 'build',
    transformIndexHtml: { order: 'post', handler: (html) => html.replace('<script type="module"', '<script type="module" blocking="render"') },
  };
}

export default defineConfig({
  // Relative paths so the app works under https://<user>.github.io/<repo>/
  base: './',
  plugins: [react(), cspPlugin(), firstPaintPlugin()],
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  build: {
    sourcemap: false,
    assetsInlineLimit: 0,
    // The marks of the stores are large and rarely change, so phones can keep them through an update.
    rolldownOptions: { output: { codeSplitting: { groups: [{ name: 'marks', test: /marks\.ts$/ }] } } },
  },
  test: { environment: 'node' },
});
