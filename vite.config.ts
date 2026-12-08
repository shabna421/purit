import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'path';
import {defineConfig, loadEnv, type Plugin} from 'vite';

function appUpdateManifestPlugin(buildId: string): Plugin {
  let outDir = 'dist';

  return {
    name: 'purit-app-update-manifest',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir;
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify({version: buildId}),
      });
    },
    closeBundle() {
      const swPath = path.resolve(__dirname, outDir, 'sw.js');
      if (fs.existsSync(swPath)) {
        const original = fs.readFileSync(swPath, 'utf8');
        const stamped = original.replace(/__PURIT_BUILD_ID__/g, buildId);
        fs.writeFileSync(swPath, stamped, 'utf8');
      }
    },
  };
}

export default defineConfig(({mode}) => {
  const env = loadEnv(mode, '.', '');
  const buildId =
    mode === 'development'
      ? 'dev'
      : (process.env.VERCEL_GIT_COMMIT_SHA || process.env.COMMIT_REF || '').slice(0, 12) ||
        Date.now().toString(36);

  return {
    plugins: [react(), tailwindcss(), appUpdateManifestPlugin(buildId)],
    define: {
      'process.env.GEMINI_API_KEY': JSON.stringify(env.GEMINI_API_KEY),
      __APP_BUILD_ID__: JSON.stringify(buildId),
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      port: 3001,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâfile watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
    },
  };
});
