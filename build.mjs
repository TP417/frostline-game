// Bundles src/ into a single inline script. Outputs:
//   dist/index.html – artifact page (no doctype/html/head/body: the host wraps it)
//   dist/dev.html   – same page wrapped in a doctype + viewport, for local testing
import * as esbuild from 'esbuild';
import fs from 'node:fs';

const watch = process.argv.includes('--watch');
const THREE_URL = 'https://cdn.jsdelivr.net/npm/three@0.159.0/build/three.min.js';

async function build() {
  const out = await esbuild.build({
    entryPoints: ['src/main.js'], bundle: true, format: 'iife', write: false,
    minify: process.argv.includes('--minify'), target: ['es2020', 'safari15'], legalComments: 'none',
  });
  const js = out.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
  const css = fs.readFileSync('src/style.css', 'utf8');
  const body = fs.readFileSync('src/body.html', 'utf8');
  const page = `<title>Frostline</title>
<meta name="claude:viewport-fit-sides" content="cover">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="theme-color" content="#0a0f1e">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Barlow:wght@400;500;700&family=Barlow+Condensed:ital,wght@1,700;1,800&family=Martian+Mono:wght@400;500&display=swap">
<style>
${css}
</style>
${body}
<script src="${THREE_URL}"></script>
<script>
${js}
</script>
`;
  fs.mkdirSync('dist', { recursive: true });
  fs.writeFileSync('dist/index.html', page);
  fs.writeFileSync('dist/dev.html', `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,user-scalable=no">
</head><body>
${page}</body></html>`);
  console.log(`built dist/index.html (${(page.length / 1024).toFixed(1)} KB)`);
}
await build();
if (watch) fs.watch('src', { recursive: true }, () => build().catch(e => console.error(e.message)));
