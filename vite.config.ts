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

export default defineConfig(({command}) => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      trailmeshDevSession(command),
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
