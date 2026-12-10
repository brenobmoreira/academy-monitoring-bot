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
  const scripts = [...html.matchAll(/<script src="(src\/[^"]+\.js)"><\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.length > 10);
  for (const src of scripts) {
    assert.match(pages, new RegExp(`apps/miniapp/${src.replace(/[.]/g, '\\.')}\\b`), `${src} missing from pages.yml`);
  }
});

test('the Pages workflow only runs by hand while Pages is not enabled', () => {
  const on = /\non:\n([\s\S]*?)\n\S/.exec(pages)[1];
  assert.match(on, /workflow_dispatch/);
  assert.doesNotMatch(on, /push:/);
});
