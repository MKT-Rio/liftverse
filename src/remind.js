// Which reminders are coming up, worked out from the schedule the app sends.
// Pure functions (no storage, no network) so the tests can run them directly.
//
// sched = {
//   off: minutes east of UTC on the phone (for example UTC+3 = 180),
//   workout: { on, at: 'HH:MM', done: 'YYYY-MM-DD' (last day trained), days: { 'YYYY-MM-DD': 'Chest & Back', ... } },
// }

const HM = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** UTC milliseconds of a local date and time, given the phone's offset in minutes. */
export function localMs(date, hm, off) {
  const [y, m, d] = date.split('-').map(Number);
  const [, h, mi] = HM.exec(hm).map(Number);
  return Date.UTC(y, m - 1, d, h, mi) - (off || 0) * 60000;
}

/** Cleans what the app sends, so a bad value never breaks the alarm. */
export function cleanSched(s) {
  s = s && typeof s === 'object' ? s : {};
  const off = Number.isFinite(+s.off) ? Math.max(-720, Math.min(840, Math.round(+s.off))) : 0;
  const w = s.workout || {};
  const days = {};
  if (w.days && typeof w.days === 'object') {
    for (const k of Object.keys(w.days).slice(0, 14)) if (DAY.test(k)) days[k] = String(w.days[k] || 'Workout').slice(0, 40);
  }
  return {
    off,
    workout: { on: !!w.on, at: HM.test(w.at) ? w.at : '18:00', done: DAY.test(w.done) ? w.done : '', days },
  };
}

/** Upcoming reminders, soonest first: [{ key, at, title, body, tag }]. Skips any key already in `sent`. */
export function upcoming(sched, now, sent = {}) {
  const s = cleanSched(sched), out = [];
  if (s.workout.on) {
    for (const date of Object.keys(s.workout.days)) {
      if (date === s.workout.done) continue;
      const at = localMs(date, s.workout.at, s.off);
      if (at < now - 15 * 60000) continue;           // more than 15 min late: skip it
      const key = 'w:' + date;
      if (sent[key]) continue;
      out.push({ key, at, tag: 'workout', title: '🏋️ ' + s.workout.days[date] + ' today', body: 'Your workout is waiting. Tap to start, even 10 minutes counts.' });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}
