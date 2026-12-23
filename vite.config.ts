/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';

/**
 * CSP en balise <meta> : un hébergement statique ne permet pas de fixer des en-têtes.
 * - `connect-src https:` : l'instance GitLab est choisie par l'utilisateur.
 * - `connect-src wss:` : les relais de rendez-vous des salons sont réglables.
 * - Pas de COOP/COEP : l'application n'utilise pas SharedArrayBuffer.
 */
const CSP = [
  "default-src 'none'", "script-src 'self'", "worker-src 'self'", "style-src 'self'", "font-src 'self'",
  "img-src 'self' data:", "media-src 'self' blob:", 'connect-src \'self\' https: wss: http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:*',
  "manifest-src 'self'", "base-uri 'none'", "form-action 'none'", "object-src 'none'",
].join('; ');

const csp = (): Plugin => ({
  name: 'freeband-csp',
  apply: 'build',
  transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' }],
});

/** Les aperçus de lien exigent des adresses absolues. `SITE_URL` sert à publier ailleurs. */
const SITE_URL = `${(process.env.SITE_URL ?? 'https://matren33.github.io/FreeBand').replace(/\/+$/, '')}/`;
const site = (): Plugin => ({ name: 'freeband-site', transformIndexHtml: { order: 'pre', handler: (html) => html.replaceAll('%SITE_URL%', SITE_URL) } });

export default defineConfig({
  // Chemins relatifs : le même `dist/` fonctionne à la racine d'un domaine ou dans /mon-depot/.
  base: './',
  plugins: [site(), csp()],
  build: { target: 'es2022', modulePreload: { polyfill: false } },
  test: { include: ['tests/unit/**/*.test.ts'], environment: 'node' },
});
