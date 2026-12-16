import test from 'node:test';
import assert from 'node:assert/strict';
import { localMs, upcoming, cleanSched } from '../src/remind.js';

const now = Date.UTC(2026, 0, 6, 6, 0);           // 09:00 at UTC+3, Tue 6 Jan 2026
const base = { off: 180, workout: { on: true, at: '18:00', done: '', days: { '2026-01-06': 'Chest & Back day', '2026-01-07': 'Legs day' } } };

test('local time uses the phone offset', () => {
  assert.equal(localMs('2026-01-06', '18:00', 180), Date.UTC(2026, 0, 6, 15, 0));
});

test('workout reminders come in order', () => {
  const u = upcoming(base, now);
  assert.deepEqual(u.map(x => x.key), ['w:2026-01-06', 'w:2026-01-07']);
  assert.match(u[0].title, /Chest & Back day today/);
});

test('no workout reminder on a day already trained, or already sent', () => {
  const u = upcoming({ ...base, workout: { ...base.workout, done: '2026-01-06' } }, now, { 'w:2026-01-07': 1 });
  assert.deepEqual(u.map(x => x.key), []);
});

test('off switches and bad input', () => {
  assert.equal(upcoming({ ...base, workout: { ...base.workout, on: false } }, now).length, 0);
  const c = cleanSched({ off: 'x', workout: { on: 1, at: '25:99', days: { bad: 'x', '2026-01-10': 'Legs' } } });
  assert.equal(c.off, 0);
  assert.equal(c.workout.at, '18:00');
  assert.deepEqual(Object.keys(c.workout.days), ['2026-01-10']);
});
