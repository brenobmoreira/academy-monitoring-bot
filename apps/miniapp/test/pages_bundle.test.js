'use strict';

// The Pages workflow copies scripts by hand: every production script index.html loads must be on
// that list, or the Telegram Mini App 404s on it (seg-pill.js / slide-confirm.js were missed in #126).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const pages = fs.readFileSync(path.join(ROOT, '..', '..', '.github', 'workflows', 'pages.yml'), 'utf8').replace(/\r\n/g, '\n');

test('the Pages bundle copies every src/ script that index.html loads', () => {
  const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="(src\/[^"?]+\.js)[^"]*"/g)].map((m) => m[1]);
  assert.ok(scripts.length > 10);
  const copied = /\n\s*cp \\\n([\s\S]*?)_site\/src\//.exec(pages); // the multi-line `cp ... _site/src/` step
  assert.ok(copied, 'the src/ copy step is still there');
  const list = copied[1].split(/\s+/).filter((f) => f && f !== '\\');
  for (const src of scripts) assert.ok(list.includes(`apps/miniapp/${src}`), `${src} missing from pages.yml`);
});

test('the Pages workflow only runs by hand while Pages is not enabled', () => {
  const on = /\non:\n([\s\S]*?)\n\S/.exec(pages)[1];
  assert.match(on, /workflow_dispatch/);
  assert.doesNotMatch(on, /push:/);
});
