import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import './generate-docs.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(ROOT, 'dist');
const distMv3 = path.join(distDir, 'mv3');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const REPO_SLUG = process.env.GITHUB_REPOSITORY || 'jiozhaoyue/AIStudioBridge';
const USERSCRIPT_RAW_URL = `https://github.com/${REPO_SLUG}/releases/latest/download/AIStudioBridge.user.js`;

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(distMv3, { recursive: true });

const userscriptBanner = `// ==UserScript==
// @name         AIStudioBridge
// @namespace    https://github.com/${REPO_SLUG}
// @version      ${pkg.version}
// @description  Zero-process cross-tab AI Studio quota relay for PureLuker (no iframe overlay)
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

await Promise.all([
  esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'entries', 'userscript.ts')],
    bundle: true,
    format: 'iife',
    target: 'es2022',
    minify: true,
    banner: { js: userscriptBanner },
    outfile: path.join(distDir, 'AIStudioBridge.user.js'),
  }),
  esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'entries', 'mv3-background.ts')],
    bundle: true,
    format: 'esm',
    target: 'es2022',
    minify: true,
    outfile: path.join(distMv3, 'background.js'),
  }),
  esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'entries', 'mv3-aistudio.ts')],
    bundle: true,
    format: 'iife',
    target: 'es2022',
    minify: true,
    outfile: path.join(distMv3, 'content-aistudio.js'),
  }),
  esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'entries', 'mv3-page-proxy.ts')],
    bundle: true,
    format: 'iife',
    target: 'es2022',
    minify: true,
    outfile: path.join(distMv3, 'page-proxy.js'),
  }),
  esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'entries', 'mv3-client.ts')],
    bundle: true,
    format: 'iife',
    target: 'es2022',
    minify: true,
    outfile: path.join(distMv3, 'content-client.js'),
  }),
]);

fs.copyFileSync(path.join(ROOT, 'extension', 'manifest.json'), path.join(distMv3, 'manifest.json'));

console.log('[build] AIStudioBridge v' + pkg.version + ' build succeeded:');
console.log(`  - Tampermonkey Userscript: ${path.join(distDir, 'AIStudioBridge.user.js')}`);
console.log(`  - MV3 Extension:           ${distMv3}`);
