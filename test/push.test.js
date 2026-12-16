import test from 'node:test';
import assert from 'node:assert/strict';
import { encryptPayload, b64u, unb64u, checkSub, vapidKeys } from '../src/push.js';

// RFC 8291 Appendix A test vector.
test('aes128gcm encryption matches RFC 8291', async () => {
  const asPub = unb64u('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8');
  const jwk = { kty: 'EC', crv: 'P-256', d: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', x: b64u(asPub.slice(1, 33)), y: b64u(asPub.slice(33, 65)), ext: true };
  const privateKey = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const publicKey = await crypto.subtle.importKey('raw', asPub, { name: 'ECDH', namedCurve: 'P-256' }, true, []);
  const body = await encryptPayload(
    'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    'BTBZMqHH6r4Tts7J_aSIgg',
    'When I grow up, I want to be a watermelon',
    { keyPair: { privateKey, publicKey }, salt: unb64u('DGv6ra1nlYgDCS1FRnbzlw') });
  assert.equal(b64u(body), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

test('VAPID key pair is made once and reused', async () => {
  const m = new Map(), store = { get: async k => m.get(k), put: async (k, v) => { m.set(k, v); } };
  const a = await vapidKeys(store), b = await vapidKeys(store);
  assert.equal(a.pub, b.pub);
  assert.equal(unb64u(a.pub).length, 65);
});

test('subscriptions are checked', async () => {
  await assert.rejects(checkSub({ endpoint: 'http://x', keys: {} }));
  await assert.rejects(checkSub({ endpoint: 'https://push.example/1', keys: { p256dh: 'AAAA', auth: 'AAAA' } }));
  const ok = await checkSub({ endpoint: 'https://push.example/1', keys: { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' } });
  assert.equal(ok.endpoint, 'https://push.example/1');
});
