import { readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { engineManifest, makeServiceWorker } from './scripts/gen-manifest.mjs';

function engineAssets(): Plugin {
  const modelBytesModule = 'virtual:engine-model-bytes';
  const resolvedModelBytes = '\0' + modelBytesModule;
  let publicDir: string;
  let outDir: string;
  let building: boolean;
  let manifest: ReturnType<typeof engineManifest> | undefined;
  const getManifest = () => manifest ??= engineManifest(publicDir);
  return {
    name: 'reversi-engine-assets',
    configResolved(config) {
      publicDir = config.publicDir;
      building = config.command === 'build' && !config.isWorker;
      outDir = resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      const manifestJson = JSON.stringify(getManifest());
      server.middlewares.use('/engine-manifest.json', (_request, response) => {
        response.setHeader('Content-Type', 'application/json');
        response.end(manifestJson);
      });
    },
    resolveId(id) {
      if (id === modelBytesModule) return resolvedModelBytes;
    },
    load(id) {
      if (id !== resolvedModelBytes) return;
      const modelFiles = Object.entries(getManifest().files)
        .filter(([file]) => file.startsWith('models/'))
        .map(([file, asset]) => [file, asset.bytes]);
      return 'export default ' + JSON.stringify(Object.fromEntries(modelFiles));
    },
    closeBundle() {
      if (!building) return;
      const manifest = getManifest();
      const assets = readdirSync(join(outDir, 'assets')).sort().map(name => 'assets/' + name);
      const appFiles = ['index.html', 'favicon.svg', ...assets];
      writeFileSync(join(outDir, 'engine-manifest.json'), JSON.stringify(manifest));
      writeFileSync(join(outDir, 'sw.js'), makeServiceWorker(publicDir, outDir, manifest, appFiles));
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss(), engineAssets()],
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  // Use the built service worker to test isolation in preview, independently of development headers.
  preview: { headers: {} },
  worker: { format: 'es' },
  // ORT uses the glue and WASM in public/ort, including in its pthread workers.
  resolve: { conditions: ['onnxruntime-web-use-extern-wasm'] },
  optimizeDeps: { exclude: ['onnxruntime-web'] },
});
