import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import './generate-docs.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(ROOT, 'dist');
const distMv3 = path.join(distDir, 'mv3');
const distTh = path.join(distDir, 'tavern-helper');
const distStExt = path.join(distDir, 'st-extension');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const REPO_SLUG = process.env.GITHUB_REPOSITORY || 'jiozhaoyue/AIStudioBridge';
const USERSCRIPT_RAW_URL = `https://github.com/${REPO_SLUG}/releases/latest/download/AIStudioBridge.user.js`;

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(distMv3, { recursive: true });
fs.mkdirSync(distTh, { recursive: true });
fs.mkdirSync(distStExt, { recursive: true });

const userscriptBanner = `// ==UserScript==
// @name         AIStudioBridge
// @namespace    https://github.com/${REPO_SLUG}
// @version      ${pkg.version}
// @description  Zero-process cross-tab AI Studio quota relay for standard OpenAI/Anthropic/Gemini web clients
// @match        https://aistudio.google.com/*
// @match        https://*.github.io/*
// @match        https://*.pages.dev/*
// @match        https://*.vercel.app/*
// @match        https://*.netlify.app/*
// @match        http://localhost/*
// @match        http://127.0.0.1/*
// @grant        unsafeWindow
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addValueChangeListener
// @grant        GM_registerMenuCommand
// @grant        GM_openInTab
// @downloadURL  ${USERSCRIPT_RAW_URL}
// @updateURL    ${USERSCRIPT_RAW_URL}
// @run-at       document-start
// ==/UserScript==`;

const defineVersion = { __ASB_VERSION__: JSON.stringify(pkg.version) };

await Promise.all([
  esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'entries', 'userscript.ts')],
    bundle: true,
    format: 'iife',
    target: 'es2022',
    minify: true,
    define: defineVersion,
    banner: { js: userscriptBanner },
    outfile: path.join(distDir, 'AIStudioBridge.user.js'),
  }),
  esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'entries', 'mv3-background.ts')],
    bundle: true,
    format: 'esm',
    target: 'es2022',
    minify: true,
    define: defineVersion,
    outfile: path.join(distMv3, 'background.js'),
  }),
  esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'entries', 'mv3-aistudio-main.ts')],
    bundle: true,
    format: 'iife',
    target: 'es2022',
    minify: true,
    define: defineVersion,
    outfile: path.join(distMv3, 'aistudio-main.js'),
  }),
  esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'entries', 'mv3-aistudio.ts')],
    bundle: true,
    format: 'iife',
    target: 'es2022',
    minify: true,
    define: defineVersion,
    outfile: path.join(distMv3, 'content-aistudio.js'),
  }),
  esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'entries', 'mv3-page-proxy.ts')],
    bundle: true,
    format: 'iife',
    target: 'es2022',
    minify: true,
    define: defineVersion,
    outfile: path.join(distMv3, 'page-proxy.js'),
  }),
  esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'entries', 'mv3-client.ts')],
    bundle: true,
    format: 'iife',
    target: 'es2022',
    minify: true,
    define: defineVersion,
    outfile: path.join(distMv3, 'content-client.js'),
  }),
  esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'entries', 'aistudio-core.ts')],
    bundle: true,
    format: 'iife',
    target: 'es2022',
    minify: true,
    define: defineVersion,
    outfile: path.join(distDir, 'asb-aistudio-core.js'),
  }),
  esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'entries', 'tavern-connector.ts')],
    bundle: true,
    format: 'esm',
    target: 'es2022',
    define: defineVersion,
    outfile: path.join(distTh, 'asb-connector.js'),
  }),
  esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'entries', 'tavern-connector.ts')],
    bundle: true,
    format: 'esm',
    target: 'es2022',
    define: defineVersion,
    outfile: path.join(distStExt, 'index.js'),
  }),
]);

fs.writeFileSync(
  path.join(distStExt, 'manifest.json'),
  JSON.stringify(
    {
      display_name: 'AIStudioBridge Connector',
      loading_order: 100,
      requires: [],
      optional: [],
      js: 'index.js',
      css: 'style.css',
      author: 'jiozhaoyue',
      version: pkg.version,
      homePage: `https://github.com/${REPO_SLUG}`,
    },
    null,
    2,
  ) + '\n',
  'utf8',
);

fs.writeFileSync(
  path.join(distStExt, 'style.css'),
  `.asb-connector-card { background: #16181f; color: #e5e7eb; border: 1px solid #2b3040; border-radius: 8px; padding: 10px; margin: 8px 0; display: flex; flex-direction: column; gap: 6px; font-size: 12px; }
.asb-header { display: flex; justify-content: space-between; align-items: center; }
.asb-row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.asb-row input, .asb-row select { flex: 1 1 130px; min-width: 0; }
.asb-status { font-size: 11px; color: #93c5fd; }
.asb-quota { font-size: 11px; color: #cbd5e1; line-height: 1.45; }
.asb-sync-details summary { cursor: pointer; color: #a5b4fc; }
`,
  'utf8',
);

fs.copyFileSync(path.join(ROOT, 'extension', 'manifest.json'), path.join(distMv3, 'manifest.json'));

console.log('[build] AIStudioBridge v' + pkg.version + ' build succeeded:');
console.log(`  - Tampermonkey Userscript: ${path.join(distDir, 'AIStudioBridge.user.js')}`);
console.log(`  - MV3 Extension:           ${distMv3}`);
