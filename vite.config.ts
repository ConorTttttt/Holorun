import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig, type PluginOption} from 'vite';
import {trailmeshSessionPlugin} from './scripts/vite-plugin-trailmesh-session.ts';

/**
 * TrailMesh dev-session broker (scripts/vite-plugin-trailmesh-session.ts): registered only
 * for `vite serve` and only while a dev network is described by TRAILMESH_RUNTIME_FILE or
 * .dev/runtime.json (written by `npm run holochain:dev`). Never part of production builds.
 */
function trailmeshDevSession(command: 'build' | 'serve'): PluginOption {
  if (command !== 'serve') return null;
  const runtimeFile = process.env.TRAILMESH_RUNTIME_FILE
    ? path.resolve(process.env.TRAILMESH_RUNTIME_FILE)
    : path.resolve(import.meta.dirname, '.dev', 'runtime.json');
  if (!fs.existsSync(runtimeFile)) return null;
  return trailmeshSessionPlugin({runtimeFile});
}

/**
 * Content-Security-Policy for production builds (security review finding M3). Injected only
 * at build time: Vite's dev server relies on inline HMR scripts that a strict CSP would block.
 * External origins are exactly the ones the UI already uses (map tiles — see
 * docs/SECURITY_MODEL.md §12 M1); fonts are bundled (M2); conductor app websockets are loopback-only.
 */
const PRODUCTION_CSP = [
  "default-src 'self'",
  // 'wasm-unsafe-eval' permits WebAssembly compilation only (libsodium in @holochain/client),
  // not JavaScript eval.
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data: blob: https:",
  "connect-src 'self' ws://127.0.0.1:* ws://localhost:* https://tiles.openfreemap.org",
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

function productionCsp(): PluginOption {
  return {
    name: 'trailmesh-production-csp',
    apply: 'build',
    transformIndexHtml() {
      return [
        {
          tag: 'meta',
          attrs: {'http-equiv': 'Content-Security-Policy', content: PRODUCTION_CSP},
          injectTo: 'head-prepend',
        },
      ];
    },
  };
}

export default defineConfig(({command}) => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      trailmeshDevSession(command),
      productionCsp(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    build: {
      // Small font subsets must stay files: inlined data: URIs would violate font-src 'self'.
      // Returning undefined keeps Vite's default size limit for every other asset.
      assetsInlineLimit: (file: string) => (file.endsWith('.woff2') ? false : undefined),
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    optimizeDeps: {
      exclude: ['maplibre-gl'],
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
