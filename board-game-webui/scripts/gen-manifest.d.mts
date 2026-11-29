interface Manifest {
  version: string;
  files: Record<string, { bytes: number; hash: string }>;
}
export function engineManifest(publicDir: string): Manifest;
export function makeServiceWorker(publicDir: string, outDir: string, engine: Manifest, appFiles: string[]): string;
