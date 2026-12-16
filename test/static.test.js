import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { buildPwa } from '../tools/build-pwa.mjs';

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

test('public/index.html is built from src/app.html (run node tools/build-pwa.mjs)', () => {
  assert.equal(read('public/index.html'), buildPwa(read('src/app.html')));
});

test('app script parses', () => {
  const html = read('src/app.html');
  const js = html.split('<script>')[1].split('</script>')[0];
  assert.doesNotThrow(() => new Function(js));
  assert.doesNotThrow(() => new Function(read('public/lv-pwa.js')));
});

test('no recorded voices or photos are shipped (their licences are not confirmed)', () => {
  for (const d of ['ph', 'vox']) assert.ok(!existsSync(new URL(`../public/${d}`, import.meta.url)) || readdirSync(new URL(`../public/${d}`, import.meta.url)).length === 0 || process.env.LV_OWN_MEDIA === '1', d);
  assert.match(read('src/app.html'), /var VOX=\{\};/);
  assert.match(read('src/app.html'), /var PHOTOS=false;/);
});

test('service worker never caches the API', () => {
  assert.match(read('public/sw.js'), /startsWith\('\/api\/'\)\) return/);
});

test('public/_headers is built from public/index.html and allows only its inline script', async () => {
  const { buildHeaders } = await import('../tools/build-pwa.mjs');
  const h = read('public/_headers');
  assert.equal(h, buildHeaders(read('public/index.html')));
  assert.match(h, /script-src 'self' 'sha256-[A-Za-z0-9+/=]{44}'/);
  assert.doesNotMatch(h, /unsafe-eval/);
  assert.match(h, /frame-ancestors 'none'/);
});

test('no personal details in what the browser gets', () => {
  for (const f of ['src/app.html', 'src/worker.js', 'src/push.js', 'src/remind.js', 'src/backup.js', 'public/lv-pwa.js', 'public/manifest.webmanifest', 'public/sw.js']) {
    const s = read(f);
    for (const w of [/workers\.dev/, /ElevenLabs/, /\d mg\b/, /clicks to dial/, /S\.med\b/]) assert.doesNotMatch(s, w, `${f} contains ${w}`);
  }
});
