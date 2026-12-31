import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/** Puts everything into one HTML file that opens with a double click, without a server or a network. */
const oneFile = (): Plugin => ({
  name: 'one-file',
  enforce: 'post',
  generateBundle(_, bundle) {
    const html = Object.values(bundle).find((f) => f.fileName.endsWith('.html'))!;
    if (html.type !== 'asset') return;
    let out = String(html.source).replace(/<script type="module"[^>]*><\/script>|<link rel="(?:stylesheet|modulepreload)"[^>]*>/g, '');
    for (const f of Object.values(bundle)) {
      if (f === html) continue;
      if (f.type === 'chunk') out = out.replace('</body>', () => `<script type="module">${f.code.replace(/__VITE_PRELOAD__\w*/g, 'void 0').replaceAll('</script', '<\\/script')}</script></body>`);
      else if (f.fileName.endsWith('.css')) out = out.replace('</head>', () => `<style>${f.source}</style></head>`);
      delete bundle[f.fileName];
    }
    html.source = out;
    html.fileName = 'userauth-process-demo.html';
  },
});
const pretend = (): Plugin => ({
  name: 'pretend-browser',
  enforce: 'pre',
  resolveId: (id, from) => (id.endsWith('/leave') && from && !from.includes('/demo/') ? here('./leave.ts') : null),
  transform: (code) => (code.includes('src="/icon.svg"') ? code.replaceAll('src="/icon.svg"', `src="data:image/svg+xml;base64,${readFileSync(here('../public/icon.svg')).toString('base64')}"`) : null),
});

export default defineConfig({
  root: here('.'),
  publicDir: false,
  plugins: [pretend(), react(), oneFile()],
  build: { outDir: here('../dist-demo'), emptyOutDir: true, assetsInlineLimit: 1e8, cssCodeSplit: false, chunkSizeWarningLimit: 4000, rolldownOptions: { output: { codeSplitting: false } } },
});
