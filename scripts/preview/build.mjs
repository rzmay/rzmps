import fs from 'node:fs/promises';
import { rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { build } from 'vite';

const root = path.resolve(import.meta.dirname, '../..');
export const previewViteConfig = {
  root: path.join(root, 'apps/demo'),
  configFile: path.join(root, 'apps/demo/vite.config.mjs'),
};
let cachedViteBuild;

/** Build once locally, or validate a shared, already-built preview site without rebuilding. */
export async function preparePreviewBuild({ output, site = process.env.RZMPS_PREVIEW_SITE } = {}) {
  if (site && !output) {
    const directory = path.resolve(site);
    if (!(await fs.stat(path.join(directory, 'preview.html')).catch(() => null))?.isFile())
      throw new Error(`RZMPS_PREVIEW_SITE must contain preview.html: ${directory}`);
    return directory;
  }
  const compile = async () => {
    const directory = output ? path.resolve(output) : await fs.mkdtemp(path.join(os.tmpdir(), 'rzmps-preview-build-'));
    if (!output) process.once('exit', () => rmSync(directory, { recursive: true, force: true }));
    try {
      await build({
        ...previewViteConfig,
        build: {
          outDir: directory,
          emptyOutDir: true,
          rollupOptions: { input: path.join(root, 'apps/demo/preview.html') },
        },
      });
      return directory;
    } catch (error) {
      if (!output) await fs.rm(directory, { recursive: true, force: true });
      throw error;
    }
  };
  if (output) return compile();
  cachedViteBuild ??= compile().catch(error => {
    cachedViteBuild = undefined;
    throw error;
  });
  return cachedViteBuild;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { output: { type: 'string' } } });
  console.log(await preparePreviewBuild({ output: values.output }));
}
