import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');

const DIST_BUDGETS = {
  'AIStudioBridge.user.js': 80 * 1024,
  'asb-aistudio-core.js': 55 * 1024,
  'mv3/content-aistudio.js': 65 * 1024,
  'mv3/page-proxy.js': 30 * 1024,
  'mv3/aistudio-main.js': 12 * 1024,
  'mv3/background.js': 12 * 1024,
  'mv3/content-client.js': 12 * 1024,
  'tavern-helper/asb-connector.js': 55 * 1024,
  'st-extension/index.js': 55 * 1024,
};

const FORBIDDEN_PATTERNS = [
  { name: 'cross-repo symbol/name coupling', re: /\b(?:PureLuker|PureTavern|Tavern-CORS-Bridge|ST-pack-transfer|ST-Vertex-PayGo|__PURELUKER|__TCB)\b/ },
  { name: 'legacy placeholder domain', re: /https?:\/\/(?:bridge|asb)\.local\b/i },
  { name: 'hand-rolled RFC6455 WebSocket GUID', re: /258EAFA5-E914-47DA-95CA-C5AB0DC85B11/i },
  { name: 'hand-rolled WebSocket frame codec', re: /function\s+(?:encodeWsFrame|parseWsFrames)\s*\(/ },
];

const failures = [];

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (entry.isFile() && /\.(?:ts|js|mjs)$/.test(entry.name)) out.push(full);
  }
  return out;
}

for (const [rel, maxBytes] of Object.entries(DIST_BUDGETS)) {
  const full = path.join(DIST, rel);
  if (!fs.existsSync(full)) {
    failures.push(`Missing build artifact: dist/${rel}`);
    continue;
  }
  const size = fs.statSync(full).size;
  console.log(`[gate] dist/${rel}: ${(size / 1024).toFixed(1)} KB / ${(maxBytes / 1024).toFixed(0)} KB`);
  if (size > maxBytes) {
    failures.push(`dist/${rel} exceeds budget (${size} > ${maxBytes})`);
  }
}

for (const targetDir of ['src', 'relay']) {
  for (const file of walkFiles(path.join(ROOT, targetDir))) {
    const rel = path.relative(ROOT, file);
    const content = fs.readFileSync(file, 'utf8');
    for (const pat of FORBIDDEN_PATTERNS) {
      if (pat.re.test(content)) {
        failures.push(`Forbidden pattern (${pat.name}) detected in ${rel}`);
      }
    }
  }
}

if (failures.length > 0) {
  console.error('[gate] FAILED:\n - ' + failures.join('\n - '));
  process.exit(1);
}
console.log('[gate] PASSED: AIStudioBridge budgets, ws reuse, zero cross-repo coupling, and zero legacy domains verified.');
