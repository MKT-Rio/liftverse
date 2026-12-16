// Daily backups of each account into D1 (binding BK). Only the synced documents and the
// reminder schedule are copied; push subscriptions, VAPID keys and sign-in data are not.
// Same content is stored once (blobs by SHA-256), so a day with few changes costs little.
// Tables (created on first use):
//   blobs(h, part, data)          JSON text in pieces of CHUNK characters
//   snaps(hub, snap, k, h, len, t) which blob each storage key had in a snapshot
export const KEEP_DAYS = 30;
export const CHUNK = 500_000;
const DAY = 864e5;

export const snapName = t => new Date(t).toISOString().slice(0, 10);
const isBackedUp = k => k === 'sched' || k.startsWith('doc:');

async function sha(s) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map(x => x.toString(16).padStart(2, '0')).join('');
}

export async function ensureTables(db) {
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS blobs (h TEXT NOT NULL, part INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (h, part))'),
    db.prepare('CREATE TABLE IF NOT EXISTS snaps (hub TEXT NOT NULL, snap TEXT NOT NULL, k TEXT NOT NULL, h TEXT NOT NULL, len INTEGER NOT NULL, t INTEGER NOT NULL, PRIMARY KEY (hub, snap, k))'),
    db.prepare('CREATE INDEX IF NOT EXISTS snaps_h ON snaps(h)'),
  ]);
}

/** Copies one account's documents into snapshot `snap` (replacing a same-named one). */
export async function backupHub(db, hub, storage, snap, now = Date.now()) {
  await ensureTables(db);
  const rows = [];
  const all = await storage.list();
  for (const [k, v] of all) {
    if (!isBackedUp(k)) continue;
    const txt = JSON.stringify(v);
    const h = await sha(txt);
    const have = await db.prepare('SELECT 1 FROM blobs WHERE h = ? AND part = 0').bind(h).first();
    if (!have) {
      const parts = [];
      for (let i = 0, n = 0; i < txt.length || n === 0; i += CHUNK, n++) parts.push(db.prepare('INSERT OR REPLACE INTO blobs (h, part, data) VALUES (?, ?, ?)').bind(h, n, txt.slice(i, i + CHUNK)));
      await db.batch(parts);
    }
    rows.push({ k, h, len: txt.length });
  }
  const stmts = [db.prepare('DELETE FROM snaps WHERE hub = ? AND snap = ?').bind(hub, snap)];
  for (const r of rows) stmts.push(db.prepare('INSERT INTO snaps (hub, snap, k, h, len, t) VALUES (?, ?, ?, ?, ?, ?)').bind(hub, snap, r.k, r.h, r.len, now));
  stmts.push(db.prepare('DELETE FROM snaps WHERE hub = ? AND t < ?').bind(hub, now - KEEP_DAYS * DAY));
  await db.batch(stmts);
  return { snap, keys: rows.length, chars: rows.reduce((a, r) => a + r.len, 0) };
}

export async function pruneOrphans(db) {
  await ensureTables(db);
  await db.prepare('DELETE FROM blobs WHERE h NOT IN (SELECT h FROM snaps)').run();
}

export async function listSnaps(db, hub) {
  await ensureTables(db);
  const { results } = await db.prepare('SELECT snap, COUNT(*) AS keys, SUM(len) AS chars, MAX(t) AS t FROM snaps WHERE hub = ? GROUP BY snap ORDER BY t DESC').bind(hub).all();
  return results;
}

async function readBlob(db, h) {
  const { results } = await db.prepare('SELECT data FROM blobs WHERE h = ? ORDER BY part').bind(h).all();
  if (!results.length) throw new Error('blob missing');
  const txt = results.map(r => r.data).join('');
  if ((await sha(txt)) !== h) throw new Error('blob damaged');
  return JSON.parse(txt);
}

/** Puts snapshot `snap` back: every backed-up key is replaced; nothing else is touched. */
export async function restoreHub(db, hub, storage, snap) {
  await ensureTables(db);
  const { results } = await db.prepare('SELECT k, h FROM snaps WHERE hub = ? AND snap = ?').bind(hub, snap).all();
  if (!results.length) return { error: 'no_such_backup' };
  const vals = new Map();
  for (const r of results) vals.set(r.k, await readBlob(db, r.h));   // read everything before changing anything
  const now = await storage.list();
  const drop = [...now.keys()].filter(k => isBackedUp(k) && !vals.has(k));
  for (let i = 0; i < drop.length; i += 128) await storage.delete(drop.slice(i, i + 128));
  for (const [k, v] of vals) await storage.put(k, v);
  return { restored: snap, keys: vals.size, removed: drop.length };
}
