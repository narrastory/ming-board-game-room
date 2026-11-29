import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const digest = data => createHash('sha256').update(data).digest('hex');

export function engineManifest(publicDir) {
  const files = {};
  for (const folder of ['models', 'ort']) {
    for (const name of readdirSync(join(publicDir, folder)).sort()) {
      const path = folder + '/' + name;
      if (!/\.(onnx|mjs|wasm)$/.test(name)) continue;
      const data = readFileSync(join(publicDir, path));
      files[path] = { bytes: data.byteLength, hash: digest(data) };
    }
  }
  return { version: digest(JSON.stringify(files)).slice(0, 12), files };
}

export function makeServiceWorker(publicDir, outDir, engine, appFiles) {
  const appVersion = digest(Buffer.concat(appFiles.map(file => readFileSync(join(outDir, file))))).slice(0, 12);
  return readFileSync(join(publicDir, 'sw.js'), 'utf8')
    .replace('/* BUILD_CONFIG */ null', JSON.stringify({ engine, appVersion, appFiles }));
}
