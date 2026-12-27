import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(ROOT, 'dist');
const distMv3 = path.join(distDir, 'mv3');
const distTh = path.join(distDir, 'tavern-helper');
const distStExt = path.join(distDir, 'st-extension');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const REPO_SLUG = process.env.GITHUB_REPOSITORY || 'jiozhaoyue/AIStudioBridge';
const RELEASE_CHANNEL = (process.env.ASB_RELEASE_CHANNEL || (String(pkg.version).includes('-') ? 'pre' : 'stable')).toLowerCase() === 'pre' ? 'pre' : 'stable';
const RELEASE_BASE = RELEASE_CHANNEL === 'pre'
  ? `https://github.com/${REPO_SLUG}/releases/download/pre`
  : `https://github.com/${REPO_SLUG}/releases/latest/download`;
const USERSCRIPT_RAW_URL = `${RELEASE_BASE}/AIStudioBridge.user.js`;
const CONNECTOR_RAW_URL = `${RELEASE_BASE}/asb-connector.js`;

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
// @match        https://*/*
// @match        http://*/*
// @match        file://*/*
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
    entryPoints: [path.join(ROOT, 'src', 'entries', 'mv3-popup.ts')],
    bundle: true,
    format: 'iife',
    target: 'es2022',
    minify: true,
    define: defineVersion,
    outfile: path.join(distMv3, 'popup.js'),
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
    banner: { js: `// AIStudioBridge TavernHelper Connector v${pkg.version} (${RELEASE_CHANNEL})\n// Stable URL: ${CONNECTOR_RAW_URL}` },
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
  `.asb-connector-card { background: #0f141c; color: #e6edf3; border: 1px solid #2b3446; border-radius: 10px; padding: 12px; margin: 10px 0; display: flex; flex-direction: column; gap: 10px; font-size: 12.5px; box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35); }
.asb-header { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding-bottom: 8px; border-bottom: 1px solid #222a38; }
.asb-title-wrap { display: flex; align-items: center; gap: 8px; }
.asb-dot { width: 8px; height: 8px; border-radius: 50%; background: #8b949e; flex-shrink: 0; }
.asb-dot.ok { background: #3fb950; box-shadow: 0 0 8px rgba(63, 185, 80, 0.6); }
.asb-dot.err { background: #f85149; box-shadow: 0 0 8px rgba(248, 81, 73, 0.55); }
.asb-badge { font-size: 11px; color: #93c5fd; background: #172033; border: 1px solid #2b3c5e; border-radius: 999px; padding: 1px 8px; }
.asb-toggle { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: #cbd5e1; cursor: pointer; }
.asb-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.asb-row input, .asb-row select { flex: 1 1 140px; min-width: 0; background: #161b22; color: #e6edf3; border: 1px solid #2b3446; border-radius: 6px; padding: 6px 8px; font-size: 12px; }
.asb-row button { background: #1f6feb; color: #ffffff; border: 1px solid #388bfd; border-radius: 6px; padding: 6px 12px; font-size: 12px; font-weight: 500; cursor: pointer; }
.asb-row button:hover { background: #388bfd; }
.asb-status { font-size: 12px; color: #93c5fd; background: #161b22; border: 1px solid #222a38; border-radius: 6px; padding: 7px 9px; }
.asb-quota { display: flex; flex-direction: column; gap: 4px; font-size: 11.5px; color: #cbd5e1; line-height: 1.5; }
.asb-sync-details { border-top: 1px solid #222a38; padding-top: 8px; }
.asb-sync-details summary { cursor: pointer; color: #a5b4fc; font-weight: 500; margin-bottom: 6px; }
`,
  'utf8',
);

fs.copyFileSync(path.join(ROOT, 'extension', 'manifest.json'), path.join(distMv3, 'manifest.json'));
fs.copyFileSync(path.join(ROOT, 'extension', 'popup.html'), path.join(distMv3, 'popup.html'));

console.log('[build] AIStudioBridge v' + pkg.version + ' build succeeded:');
console.log(`  - Tampermonkey Userscript: ${path.join(distDir, 'AIStudioBridge.user.js')}`);
console.log(`  - MV3 Extension:           ${distMv3}`);
