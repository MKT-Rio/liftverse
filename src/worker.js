// Liftverse — a gym app as its own Home Screen web app.
// Static app in ./public; this Worker adds:
//   /api/account          create an account (returns a private sync code)   — at most MAX_ACCOUNTS
//   /api/me               check a code
//   /api/docs, /api/doc   the synced documents (same layout as the Claude artifact db API the app was first written for)
//   /api/push/*           Web Push: key, subscribe, unsubscribe, test
//   /api/rest             schedule / cancel the "rest over" notification
//   /api/sched            workout reminder schedule
//   /api/ai               Workers AI in place of Claude's sample()
//   /api/code/rotate      swap the sync code for a new one (codes expire after CODE_DAYS)
//   /api/backups          list this account's daily backups; /api/backups/restore puts one back
// Every /api route except /api/account needs the header X-LV-Key: <code>.
// Sign-up is closed unless SIGNUP_OPEN is "1". A daily cron copies every account to D1 (BK).
import { DurableObject } from 'cloudflare:workers';
import { vapidKeys, sendPush, checkSub, setPushSubject } from './push.js';
import { cleanSched, upcoming } from './remind.js';
import { backupHub, restoreHub, listSnaps, pruneOrphans, snapName } from './backup.js';

const CODE_RE = /^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/;
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_DOC = 1_900_000;            // a little under the 2 MB storage value limit
const TEXT_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const VISION_MODEL = '@cf/meta/llama-3.2-11b-vision-instruct';
const CODE_DAYS = 180;          // a sync code stops working this many days after it was made
const DAY = 864e5;

// Same security headers as public/_headers, for the API's own responses.
const SEC_HEADERS = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin',
};

export const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...SEC_HEADERS } });
const err = (code, status = 400) => json({ error: code }, status);

export function newCode() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  const s = [...b].map(x => ALPHA[x % 32]).join('');
  return s.match(/.{4}/g).join('-');
}
export const normCode = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/(.{4})(?=.)/g, '$1-');

async function sha(s) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map(x => x.toString(16).padStart(2, '0')).join('');
}
const hubFor = async (env, code) => env.HUB.get(env.HUB.idFromName('acct:' + await sha(code)));

/** Finds the account a code opens. A rotated code's hub only points at the account's first hub,
 *  so the data never moves and the idFromName scheme stays the same. */
async function openAccount(env, code, path) {
  const h = await sha(code);
  const named = env.HUB.get(env.HUB.idFromName('acct:' + h));
  const r = await named.resolve();
  if (!r) return { state: 'bad' };
  const hub = r.alias ? env.HUB.get(env.HUB.idFromString(r.alias)) : named;
  const c = await hub.check(h, !!r.alias, Date.now());
  if (c.state === 'expired' && (path === '/api/me' || path === '/api/code/rotate')) c.state = 'ok';
  return { ...c, hub, h };
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      if (url.pathname === '/api/account' && request.method === 'POST') {
        if (env.SIGNUP_OPEN !== '1') return err('full', 403);
        const ip = request.headers.get('CF-Connecting-IP') || 'x';
        if (env.SIGNUP) { const { success } = await env.SIGNUP.limit({ key: ip }); if (!success) return err('slow_down', 429); }
        const root = env.ROOT.get(env.ROOT.idFromName('root'));
        const ok = await root.claim(+(env.MAX_ACCOUNTS || 3));
        if (!ok) return err('full', 403);
        const code = newCode();
        await (await hubFor(env, code)).init();
        return json({ code });
      }
      const code = normCode(request.headers.get('X-LV-Key'));
      if (!CODE_RE.test(code)) return err('no_key', 401);
      const acct = await openAccount(env, code, url.pathname);
      if (acct.state === 'expired') return err('code_expired', 401);
      if (acct.state !== 'ok') return err('bad_key', 401);
      const hub = acct.hub;

      if (url.pathname === '/api/me') return json({ ok: true, expires: acct.expires, renew: acct.expires - Date.now() < 14 * DAY });
      if (url.pathname === '/api/code/rotate' && request.method === 'POST') {
        const next = newCode();
        const nh = await sha(next);
        await env.HUB.get(env.HUB.idFromName('acct:' + nh)).setAlias(await hub.idString());
        const old = await hub.setPending(nh);
        if (old) await env.HUB.get(env.HUB.idFromName('acct:' + old)).retire();
        return json({ code: next });
      }
      if (url.pathname === '/api/backups' && request.method === 'GET') return json({ backups: env.BK ? await listSnaps(env.BK, await hub.idString()) : [] });
      if (url.pathname === '/api/backups/restore' && request.method === 'POST') {
        if (!env.BK) return err('no_backups', 404);
        const b = await request.json().catch(() => ({}));
        return json(await hub.restore(String(b.snap || '')));
      }
      if (url.pathname === '/api/stats') return json({ accounts: await env.ROOT.get(env.ROOT.idFromName('root')).count(), max: +(env.MAX_ACCOUNTS || 3) });
      if (url.pathname === '/api/ai' && request.method === 'POST') {
        if (env.AI_LIMIT) { const { success } = await env.AI_LIMIT.limit({ key: code }); if (!success) return err('rate_limited', 429); }
        return json(await runAI(env, await request.json(), hub));
      }
      return hub.fetch(request);
    } catch (e) {
      console.error('api error', e && e.stack || e);
      return err('server_error', 500);
    }
  },

  /** Daily: copy every account to D1 and keep 30 days. */
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runBackups(env, event.scheduledTime || Date.now()));
  },
};

export async function runBackups(env, now = Date.now()) {
  if (!env.BK) return { skipped: 'no BK binding' };
  const root = env.ROOT.get(env.ROOT.idFromName('root'));
  const seed = String(env.BACKUP_SEED || '').split(',').map(s => s.trim()).filter(s => /^[0-9a-f]{64}$/.test(s));
  const ids = await root.hubs(seed);
  const out = [];
  for (const id of ids) {
    try { out.push({ id: id.slice(0, 8), ...(await env.HUB.get(env.HUB.idFromString(id)).backup(snapName(now))) }); }
    catch (e) { console.error('backup failed', id.slice(0, 8), e && e.message); out.push({ id: id.slice(0, 8), error: String(e && e.message) }); }
  }
  await pruneOrphans(env.BK);
  console.log('backups', JSON.stringify(out));
  return out;
}

/** Workers AI in place of Claude's sample(): { messages, tools?, image? } → { text, tool_calls? } */
export async function runAI(env, body, hub) {
  const msgs = (Array.isArray(body.messages) ? body.messages : []).slice(-24).map(m => ({
    role: ['system', 'user', 'assistant', 'tool'].includes(m.role) ? m.role : 'user',
    content: typeof m.content === 'string' ? m.content.slice(0, 20000) : JSON.stringify(m.content || '').slice(0, 20000),
    ...(m.role === 'tool' && m.name ? { name: String(m.name).slice(0, 60) } : {}),
  }));
  if (!msgs.length) return { error: 'empty' };
  if (typeof body.image === 'string' && body.image.length < 2_500_000) {
    if (!(await hub.flag('vision_agreed'))) {
      try { await env.AI.run(VISION_MODEL, { prompt: 'agree' }); } catch (e) { /* already agreed */ }
      await hub.setFlag('vision_agreed');
    }
    const out = await env.AI.run(VISION_MODEL, { messages: msgs.filter(m => m.role !== 'tool'), image: body.image, max_tokens: 1200 });
    return { text: String(out?.response ?? '') };
  }
  const tools = (Array.isArray(body.tools) ? body.tools : []).slice(0, 16).map(t => ({ name: String(t.name), description: String(t.description || '').slice(0, 600), parameters: t.parameters || t.inputSchema || { type: 'object', properties: {} } }));
  const out = await env.AI.run(TEXT_MODEL, { messages: msgs, max_tokens: 1500, ...(tools.length ? { tools } : {}) });
  const calls = (out?.tool_calls || []).map(c => {
    const f = c.function || c;
    let a = f.arguments;
    if (typeof a === 'string') { try { a = JSON.parse(a); } catch { a = {}; } }
    return { name: f.name, arguments: a || {} };
  }).filter(c => c.name);
  const text = typeof out?.response === 'string' ? out.response : (out?.choices?.[0]?.message?.content || '');
  return calls.length ? { text, tool_calls: calls } : { text };
}

/** Counts accounts so strangers cannot fill the free plan. */
export class Root extends DurableObject {
  async count() { return (await this.ctx.storage.get('n')) || 0; }
  /** The accounts the daily backup walks (Durable Object ids, never codes). */
  async addHub(id) {
    const set = new Set((await this.ctx.storage.get('hubs')) || []);
    if (!set.has(id)) { set.add(id); await this.ctx.storage.put('hubs', [...set]); }
  }
  async hubs(seed = []) {
    const set = new Set((await this.ctx.storage.get('hubs')) || []);
    const n = set.size;
    for (const id of seed) set.add(id);
    if (set.size !== n) await this.ctx.storage.put('hubs', [...set]);
    return [...set];
  }
  async claim(max) {
    const n = (await this.ctx.storage.get('n')) || 0;
    if (n >= max) return false;
    await this.ctx.storage.put('n', n + 1);
    return true;
  }
}

/** One account: documents, push subscriptions, VAPID keys and the reminder alarm. */
export class Hub extends DurableObject {
  async init() { await this.ctx.storage.put('init', Date.now()); await this.ctx.storage.put('auth', { cur: null, pend: null, since: Date.now() }); }
  async ok() { return !!(await this.ctx.storage.get('init')); }
  async idString() { return this.ctx.id.toString(); }

  /** { alias } for a rotated code's hub, { init } for an account's own hub, null for neither. */
  async resolve() {
    const a = await this.ctx.storage.get('alias');
    if (a) return { alias: a };
    return (await this.ctx.storage.get('init')) ? { init: true } : null;
  }
  async setAlias(id) { await this.ctx.storage.put('alias', id); }
  async retire() { if (!(await this.ctx.storage.get('init'))) await this.ctx.storage.deleteAll(); }

  /** Which code is valid: the first one (cur null, reached by name) or the latest rotated one.
   *  A new code waits as `pend` and takes over the first time it is used, so a phone that
   *  never got the new code keeps working until then. */
  async check(h, viaAlias, now) {
    const st = this.ctx.storage;
    if (!(await st.get('init'))) return { state: 'bad' };
    let a = await st.get('auth');
    if (!a) { a = { cur: null, pend: null, since: now }; await st.put('auth', a); }
    let ok = false;
    if (a.pend && a.pend.h === h && viaAlias) {
      const old = a.cur;
      a = { cur: h, pend: null, since: now };
      await st.put('auth', a);
      if (old) this.retireLater = old;
      ok = true;
    } else if (viaAlias ? a.cur === h : a.cur === null) ok = true;
    if (!ok) return { state: 'bad' };
    if (!(await st.get('registered'))) {
      try { await this.env.ROOT.get(this.env.ROOT.idFromName('root')).addHub(this.ctx.id.toString()); await st.put('registered', 1); } catch (e) { /* next time */ }
    }
    const expires = a.since + CODE_DAYS * DAY;
    if (this.retireLater) { const old = this.retireLater; this.retireLater = null; try { await this.env.HUB.get(this.env.HUB.idFromName('acct:' + old)).retire(); } catch (e) {} }
    return { state: now > expires ? 'expired' : 'ok', expires };
  }
  /** Stores the hash of a new code; returns the hash of an older pending code to retire. */
  async setPending(h) {
    const st = this.ctx.storage;
    const a = (await st.get('auth')) || { cur: null, pend: null, since: Date.now() };
    const old = a.pend && a.pend.h;
    a.pend = { h, t: Date.now() };
    await st.put('auth', a);
    return old || null;
  }

  async backup(snap) {
    if (!this.env.BK || !(await this.ctx.storage.get('init'))) return { skipped: true };
    return backupHub(this.env.BK, this.ctx.id.toString(), this.ctx.storage, snap);
  }
  async restore(snap) {
    if (!snap) return { error: 'no_snap' };
    const pre = await this.backup('pre-restore-' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-'));
    const r = await restoreHub(this.env.BK, this.ctx.id.toString(), this.ctx.storage, snap);
    if (!r.error) await this.arm();
    return { ...r, saved_first: pre };
  }
  async flag(k) { return !!(await this.ctx.storage.get('flag:' + k)); }
  async setFlag(k) { await this.ctx.storage.put('flag:' + k, 1); }

  async fetch(request) {
    const url = new URL(request.url), st = this.ctx.storage, p = url.pathname, m = request.method;
    const ns = url.searchParams.get('ns') === 'p' ? 'p' : 'c';

    if (p === '/api/docs' && m === 'GET') {
      const map = await st.list({ prefix: 'doc:' + ns + ':' });
      const docs = [];
      for (const [k, v] of map) docs.push({ id: k.slice(6), data: v });
      return json({ docs });
    }
    if (p === '/api/doc') {
      const id = String(url.searchParams.get('id') || '');
      if (!id || id.length > 200 || /[\u0000-\u001f]/.test(id)) return err('bad_id');
      const key = 'doc:' + ns + ':' + id;
      if (m === 'GET') { const v = await st.get(key); return json(v === undefined ? { exists: false } : { exists: true, data: v }); }
      if (m === 'PUT') {
        const txt = await request.text();
        if (txt.length > MAX_DOC) return err('too_big', 413);
        let v; try { v = JSON.parse(txt); } catch { return err('bad_json'); }
        await st.put(key, v);
        return json({ ok: true });
      }
      if (m === 'DELETE') { await st.delete(key); return json({ ok: true }); }
    }

    if (p === '/api/push/key') return json({ key: (await vapidKeys(st)).pub });
    if (p === '/api/push/subscribe' && m === 'POST') {
      let sub; try { sub = await checkSub(await request.json()); } catch (e) { return err('sub_invalid'); }
      const subs = (await st.get('subs')) || {};
      subs[await sha(sub.endpoint)] = { ...sub, fails: 0, t: Date.now() };
      await st.put('subs', subs);
      return json({ ok: true, devices: Object.keys(subs).length });
    }
    if (p === '/api/push/unsubscribe' && m === 'POST') {
      const b = await request.json().catch(() => ({}));
      const subs = (await st.get('subs')) || {};
      delete subs[await sha(String(b.endpoint || ''))];
      await st.put('subs', subs);
      return json({ ok: true });
    }
    if (p === '/api/push/test' && m === 'POST') {
      const sent = await this.notify({ title: 'Liftverse 🔔', body: 'Notifications are on. Rest timers and reminders will show up here.', tag: 'test' });
      return json({ sent });
    }

    if (p === '/api/rest') {
      if (m === 'DELETE') { await st.delete('rest'); await this.arm(); return json({ ok: true }); }
      if (m === 'POST') {
        const b = await request.json().catch(() => ({}));
        const at = +b.at;
        if (!(at > Date.now() - 5000 && at < Date.now() + 3 * 3600_000)) return err('bad_time');
        await st.put('rest', { at, title: String(b.title || 'Rest over 💪').slice(0, 80), body: String(b.body || 'Time for your next set.').slice(0, 160) });
        await this.arm();
        return json({ ok: true });
      }
    }
    if (p === '/api/sched') {
      if (m === 'GET') return json({ sched: (await st.get('sched')) || null, next: upcoming((await st.get('sched')) || {}, Date.now(), (await st.get('sent')) || {}).slice(0, 5) });
      if (m === 'POST') {
        await st.put('sched', cleanSched(await request.json().catch(() => ({}))));
        await this.arm();
        return json({ ok: true });
      }
    }
    return err('not_found', 404);
  }

  /** Sets the alarm for whatever comes first: the rest timer or the next reminder. */
  async arm() {
    const st = this.ctx.storage, now = Date.now();
    const rest = await st.get('rest');
    const list = upcoming((await st.get('sched')) || {}, now, (await st.get('sent')) || {});
    const times = [];
    if (rest) times.push(rest.at);
    if (list.length) times.push(list[0].at);
    if (!times.length) { await st.deleteAlarm(); return; }
    await st.setAlarm(Math.max(now + 500, Math.min(...times)));
  }

  async alarm() {
    const st = this.ctx.storage, now = Date.now();
    const rest = await st.get('rest');
    if (rest && rest.at <= now + 1500) {
      await st.delete('rest');
      await this.notify({ title: rest.title, body: rest.body, tag: 'rest', url: '/' });
    }
    const sent = (await st.get('sent')) || {};
    for (const r of upcoming((await st.get('sched')) || {}, now, sent)) {
      if (r.at > now + 30_000) break;
      sent[r.key] = now;
      await this.notify({ title: r.title, body: r.body, tag: r.tag, url: '/' });
    }
    for (const k of Object.keys(sent)) if (now - sent[k] > 20 * 864e5) delete sent[k];
    await st.put('sent', sent);
    await this.arm();
  }

  /** Sends to every device of this account; drops subscriptions the browser has thrown away. */
  async notify(payload) {
    const st = this.ctx.storage, subs = (await st.get('subs')) || {};
    const ids = Object.keys(subs);
    if (!ids.length) return 0;
    setPushSubject(this.env && this.env.PUSH_SUBJECT);
    const keys = await vapidKeys(st);
    let sent = 0, changed = false;
    for (const id of ids) {
      try {
        const s = await sendPush(keys, subs[id], payload);
        if (s >= 200 && s < 300) { sent++; if (subs[id].fails) { subs[id].fails = 0; changed = true; } }
        else if (s === 404 || s === 410) { delete subs[id]; changed = true; }
        else { subs[id].fails = (subs[id].fails || 0) + 1; changed = true; if (subs[id].fails >= 5) delete subs[id]; }
      } catch (e) { console.error('push failed', e && e.message); }
    }
    if (changed) await st.put('subs', subs);
    return sent;
  }
}
