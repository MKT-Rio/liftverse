// Builds public/index.html (the Home Screen app) from src/app.html (the same file
// that is published as the Claude artifact). Run after every change to src/app.html:
//   node tools/build-pwa.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export function buildPwa(src) {
  const head = '<head><meta charset=utf8>';
  if (!src.includes(head)) throw new Error('app.html: <head><meta charset=utf8> not found');
  if (src.split('<script>').length !== 2) throw new Error('app.html: expected exactly one inline <script>');
  return src
    .replace(head, head +
      '<link rel="manifest" href="/manifest.webmanifest">' +
      '<link rel="apple-touch-icon" href="/apple-touch-icon.png">' +
      '<meta name="theme-color" content="#0b0f2a">' +
      '<meta name="apple-mobile-web-app-capable" content="yes">' +
      '<meta name="mobile-web-app-capable" content="yes">' +
      '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">' +
      '<meta name="apple-mobile-web-app-title" content="Liftverse">' +
      '<title>Liftverse</title>')
    .replace('<script>', '<script src="/lv-pwa.js"></script><script>');
}

// Security headers for every static file, with the app's one inline script allowed by its hash.
// Written to public/_headers (Workers static assets apply it; the API sets its own in worker.js).
export function buildHeaders(indexHtml) {
  const parts = indexHtml.split('<script>');
  if (parts.length !== 2) throw new Error('index.html: expected exactly one inline <script>');
  const js = parts[1].split('</script>')[0];
  const hash = createHash('sha256').update(js, 'utf8').digest('base64');
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'sha256-${hash}'`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob:",
    "media-src 'self' data: blob:",
    "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
  return [
    '# Written by tools/build-pwa.mjs. Do not edit by hand.',
    '/*',
    `  Content-Security-Policy: ${csp}`,
    '  Strict-Transport-Security: max-age=31536000; includeSubDomains',
    '  X-Content-Type-Options: nosniff',
    '  X-Frame-Options: DENY',
    '  Referrer-Policy: no-referrer',
    '  Permissions-Policy: camera=(self), microphone=(), geolocation=(), payment=(), usb=()',
    '  Cross-Origin-Opener-Policy: same-origin',
    '',
  ].join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = buildPwa(readFileSync(join(root, 'src/app.html'), 'utf8'));
  writeFileSync(join(root, 'public/index.html'), out);
  writeFileSync(join(root, 'public/_headers'), buildHeaders(out));
  console.log('public/index.html and public/_headers written', out.length, 'bytes');
}
