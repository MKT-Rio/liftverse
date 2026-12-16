// Web Push with nothing but Web Crypto: VAPID (RFC 8292) + aes128gcm payload
// encryption (RFC 8291). Adapted from apps/qtatie/src/worker/push.js.
// No secret in git: each account's Durable Object makes its own VAPID key pair
// the first time it is needed and keeps it in its own storage.
//
// iPhone: notifications only reach the app once it is added to the Home Screen
// (iOS 16.4+). The settings screen says so.

const enc = new TextEncoder();
// VAPID "sub" claim: a contact for push services. Set PUSH_SUBJECT in wrangler.jsonc
// (your Worker's https address or a mailto: address); see README.
let SUBJECT = 'mailto:admin@example.com';
export const setPushSubject = s => { if (/^(https:\/\/|mailto:)\S+$/.test(String(s || ''))) SUBJECT = String(s); };

export const b64u = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const unb64u = s => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(s).length + 3) % 4)), c => c.charCodeAt(0));
const concat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };

/** `store` is a Durable Object storage (get/put). Returns { key: CryptoKey, pub: base64url }. */
export async function vapidKeys(store) {
  let row = await store.get('vapid');
  if (!row) {
    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
    const pub = b64u(await crypto.subtle.exportKey('raw', kp.publicKey));
    row = { jwk, pub };
    await store.put('vapid', row);
  }
  const key = await crypto.subtle.importKey('jwk', row.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  return { key, pub: row.pub };
}

async function vapidHeader(keys, endpoint) {
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const body = b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SUBJECT })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.key, enc.encode(`${head}.${body}`));
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${keys.pub}`;
}

async function hmac(key, data) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}

/** RFC 8291, single record. Exported for tests: `opts` can pin the salt and the sender key pair. */
export async function encryptPayload(p256dh, auth, plaintext, opts = {}) {
  const uaPublic = unb64u(p256dh);
  const authSecret = unb64u(auth);
  const as = opts.keyPair || await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  const salt = opts.salt || crypto.getRandomValues(new Uint8Array(16));
  const prkKey = await hmac(authSecret, ecdh);
  const ikm = await hmac(prkKey, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic, new Uint8Array([1])));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(enc.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, concat(enc.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);
  const key = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const data = concat(typeof plaintext === 'string' ? enc.encode(plaintext) : plaintext, new Uint8Array([2]));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, data));
  const rs = new Uint8Array([0, 0, 0x10, 0]);
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, cipher);
}

/** Sends one notification to one subscription. Returns the push service's HTTP status. */
export async function sendPush(keys, sub, payload, urgency = 'high') {
  const body = await encryptPayload(sub.keys.p256dh, sub.keys.auth, JSON.stringify(payload));
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      Authorization: await vapidHeader(keys, sub.endpoint),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: '600',
      Urgency: urgency,
    },
    body,
  });
  return res.status;
}

/** Checks a subscription from the browser before it is stored. Throws on anything odd. */
export async function checkSub(s) {
  const endpoint = s && typeof s.endpoint === 'string' ? s.endpoint : '';
  const u = new URL(endpoint);
  if (u.protocol !== 'https:' || endpoint.length > 1000) throw new Error('endpoint_invalid');
  const p256dh = s.keys?.p256dh, auth = s.keys?.auth;
  if (typeof p256dh !== 'string' || typeof auth !== 'string' || unb64u(p256dh).length !== 65 || unb64u(auth).length !== 16) throw new Error('keys_invalid');
  await crypto.subtle.importKey('raw', unb64u(p256dh), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  return { endpoint, keys: { p256dh, auth } };
}
