/* Liftverse Home Screen app: stands in for what the Claude artifact runtime gives the page.
   window.claude.use('db' | 'user' | 'downloads' | 'sample') → same shapes the app already uses,
   backed by this app's own Worker. window.LVP: account, push notifications, rest timer and reminders.
   Loaded before the app script. */
(function () {
  'use strict';
  var KEY = 'liftverse.key';
  var code = '';
  try { code = localStorage.getItem(KEY) || ''; } catch (e) {}

  function api(path, opt, retried) {
    opt = opt || {};
    var h = { 'X-LV-Key': code };
    if (opt.body !== undefined) h['Content-Type'] = 'application/json';
    return fetch('/api' + path, { method: opt.method || 'GET', headers: h, body: opt.body === undefined ? undefined : (typeof opt.body === 'string' ? opt.body : JSON.stringify(opt.body)), signal: opt.signal })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (d) {
          if (!r.ok) { var e = new Error(d.error || ('http_' + r.status)); e.code = d.error || 'http_' + r.status; e.status = r.status; throw e; }
          return d;
        });
      }).catch(function (e) {
        // The code is older than its 6 months: get a new one, then try once more.
        if (e.code === 'code_expired' && !retried) return rotate().then(function () { return api(path, opt, true); });
        // Another phone swapped the code: ask for the new one (the data on this phone stays).
        if (e.code === 'bad_key' && code && path !== '/me') askNewCode();
        throw e;
      });
  }

  /* ---------- sync code: rotation and expiry ---------- */
  var rotating = null;
  function rotate() {
    if (rotating) return rotating;
    rotating = fetch('/api/code/rotate', { method: 'POST', headers: { 'X-LV-Key': code } })
      .then(function (r) { return r.json().then(function (d) { if (!r.ok || !d.code) throw new Error(d.error || 'rotate_failed'); return d.code; }); })
      // Keep the old code until the new one has worked once, so a lost reply never locks the phone out.
      .then(function (next) { var old = code; code = next; return api('/me').then(function () { setCode(next); return next; }, function (e) { code = old; throw e; }); })
      .then(function (c) { rotating = null; return c; }, function (e) { rotating = null; throw e; });
    return rotating;
  }
  var asked = false;
  function askNewCode() {
    if (asked || !document.body) return; asked = true;
    welcome(true);
  }

  /* ---------- db: the subset of the artifact db API the app uses ---------- */
  function snap(id, d) { return { id: id, exists: d !== undefined, data: function () { return d; } }; }
  function col(ns) {
    return {
      doc: function (id) {
        return {
          get: function () { return api('/doc?ns=' + ns + '&id=' + encodeURIComponent(id)).then(function (r) { return snap(id, r.exists ? r.data : undefined); }); },
          set: function (data) { return api('/doc?ns=' + ns + '&id=' + encodeURIComponent(id), { method: 'PUT', body: data }); },
          delete: function () { return api('/doc?ns=' + ns + '&id=' + encodeURIComponent(id), { method: 'DELETE' }); },
        };
      },
      get: function () { return api('/docs?ns=' + ns).then(function (r) { var docs = (r.docs || []).map(function (x) { return snap(x.id, x.data); }); return { docs: docs, size: docs.length, empty: !docs.length, forEach: function (f) { docs.forEach(f); } }; }); },
    };
  }
  var DB = {
    collection: function () { return col('c'); },
    doc: function () { return { collection: function () { return col('p'); } }; },
  };

  /* ---------- sample(): Workers AI through /api/ai ---------- */
  function toMsgs(input) { return typeof input === 'string' ? [{ role: 'user', content: input }] : (input || []).map(function (m) { return { role: m.role, content: String(m.content || '') }; }); }
  function blobB64(b) { return new Promise(function (res, rej) { var r = new FileReader(); r.onload = function () { res(String(r.result)); }; r.onerror = rej; r.readAsDataURL(b); }); }
  function sample(input, opts) {
    opts = opts || {};
    var msgs = toMsgs(input), tools = opts.tools || [], rounds = 0;
    var defs = tools.map(function (t) { return { name: t.name, description: t.description, parameters: t.inputSchema || { type: 'object', properties: {} } }; });
    var img = opts.images && opts.images[0] ? blobB64(opts.images[0]) : Promise.resolve(null);
    return img.then(function (image) {
      function step() {
        return api('/ai', { method: 'POST', body: { messages: msgs, tools: defs, image: image || undefined }, signal: opts.signal }).then(function (r) {
          if (r.tool_calls && r.tool_calls.length && rounds < 5) {
            rounds++;
            msgs.push({ role: 'assistant', content: JSON.stringify({ tool_calls: r.tool_calls }) });
            return r.tool_calls.reduce(function (p, c) {
              return p.then(function () {
                var t = tools.filter(function (x) { return x.name === c.name; })[0];
                return Promise.resolve().then(function () { return t ? t.execute(c.arguments || {}) : { error: 'unknown tool' }; })
                  .then(function (out) { msgs.push({ role: 'tool', name: c.name, content: typeof out === 'string' ? out : JSON.stringify(out) }); },
                        function (e) { msgs.push({ role: 'tool', name: c.name, content: 'Error: ' + (e && e.message || e) }); });
              });
            }, Promise.resolve()).then(step);
          }
          var text = String(r.text || '');
          if (opts.onText) try { opts.onText({ text: text, delta: text }); } catch (e) {}
          return { text: text, truncated: false };
        });
      }
      return step();
    }).catch(function (e) { throw { code: e.code === 'rate_limited' ? 'rate_limited' : (e.code || 'error'), message: e.message || 'AI error' }; });
  }
  sample.json = function (input, opts) {
    var msgs = toMsgs(input);
    msgs[msgs.length - 1].content += '\n\nReply with only valid JSON: no words before or after it, no code fences.';
    return sample(msgs, opts).then(function (r) {
      var t = r.text.replace(/```(?:json)?/g, '').trim(), a = t.search(/[[{]/), b = Math.max(t.lastIndexOf('}'), t.lastIndexOf(']'));
      try { return JSON.parse(t.slice(a, b + 1)); } catch (e) { throw { code: 'bad_json', message: 'The AI answer was not readable. Try again.', text: r.text }; }
    });
  };
  sample.limits = function () { return Promise.resolve({ images: 1 }); };

  /* ---------- downloads ---------- */
  var DL = { save: function (o) { var b = new Blob([o.data], { type: 'application/json' }), a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = o.filename || 'liftverse.json'; document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1500); return Promise.resolve(); } };

  window.claude = {
    use: function (name) {
      if (name === 'downloads') return Promise.resolve(DL);
      if (!code) return Promise.resolve(null);
      if (name === 'db') return Promise.resolve(DB);
      if (name === 'user') return Promise.resolve({ id: function () { return Promise.resolve('me'); }, isOwner: function () { return true; }, canEdit: function () { return true; } });
      if (name === 'sample') return Promise.resolve(sample);
      return Promise.resolve(null);
    },
  };

  /* ---------- account ---------- */
  function setCode(c) { code = c; try { localStorage.setItem(KEY, c); } catch (e) {} }

  /* ---------- push ---------- */
  var isIos = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var standalone = (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  function b64ToBytes(s) { return Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), function (c) { return c.charCodeAt(0); }); }
  var reg = null;
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').then(function (r) { reg = r; }).catch(function () {});

  var LVP = {
    pwa: true, standalone: standalone, ios: isIos,
    code: function () { return code; },
    signedIn: function () { return !!code; },
    create: function () { return fetch('/api/account', { method: 'POST' }).then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || 'failed'); setCode(d.code); return d.code; }); }); },
    join: function (c) { var old = code; code = String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/(.{4})(?=.)/g, '$1-'); return api('/me').then(function () { setCode(code); return code; }, function (e) { code = old; throw e; }); },
    rotate: function () { return rotate(); },
    signOut: function () { try { localStorage.removeItem(KEY); localStorage.removeItem('liftverse.sync.v1'); } catch (e) {} code = ''; },
    pushState: function () {
      if (isIos && !standalone) return Promise.resolve('ios-install');
      if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return Promise.resolve('unsupported');
      if (Notification.permission === 'denied') return Promise.resolve('denied');
      return navigator.serviceWorker.ready.then(function (r) { return r.pushManager.getSubscription(); }).then(function (s) { return s && Notification.permission === 'granted' ? 'on' : 'off'; });
    },
    pushOn: function () {
      return Notification.requestPermission().then(function (perm) {
        if (perm !== 'granted') return perm === 'denied' ? 'denied' : 'off';
        return Promise.all([navigator.serviceWorker.ready, api('/push/key')]).then(function (x) {
          var r = x[0], key = b64ToBytes(x[1].key);
          return r.pushManager.getSubscription().then(function (sub) {
            if (sub && sub.options && sub.options.applicationServerKey) {
              var old = new Uint8Array(sub.options.applicationServerKey);
              if (old.length !== key.length || old.some(function (v, i) { return v !== key[i]; })) return sub.unsubscribe().then(function () { return null; });
            }
            return sub;
          }).then(function (sub) { return sub || r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }); })
            .then(function (sub) { return api('/push/subscribe', { method: 'POST', body: sub.toJSON() }); }).then(function () { return 'on'; });
        });
      });
    },
    pushOff: function () {
      return navigator.serviceWorker.ready.then(function (r) { return r.pushManager.getSubscription(); }).then(function (s) {
        if (!s) return 'off';
        return api('/push/unsubscribe', { method: 'POST', body: { endpoint: s.endpoint } }).catch(function () {}).then(function () { return s.unsubscribe(); }).then(function () { return 'off'; });
      });
    },
    pushTest: function () { return api('/push/test', { method: 'POST', body: {} }); },
    /* rest timer: the server sends "Rest over" at `at` unless the app cancels it first */
    restPending: false,
    rest: function (at, title, body) { if (!code) return; LVP.restPending = true; api('/rest', { method: 'POST', body: { at: at, title: title, body: body } }).catch(function () { LVP.restPending = false; }); },
    restCancel: function () { if (!code || !LVP.restPending) return; LVP.restPending = false; api('/rest', { method: 'DELETE' }).catch(function () {}); },
    sched: function (s) { if (!code) return Promise.resolve(); return api('/sched', { method: 'POST', body: s }).catch(function () {}); },
  };
  window.LVP = LVP;
  /* ---------- first open: install guide, what the app does, then account ---------- */
  var installEvt = null;
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); installEvt = e; LVP.canInstall = true; if (window.__lvwelDraw) window.__lvwelDraw(); });
  LVP.install = function () { if (!installEvt) return Promise.resolve(false); installEvt.prompt(); return installEvt.userChoice.then(function (c) { installEvt = null; return c && c.outcome === 'accepted'; }); };
  var ua = navigator.userAgent, iosOther = isIos && /CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);
  var SHARE = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-5px"><path d="M12 3v12"/><path d="m7 8 5-5 5 5"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/></svg>';
  var ADD = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="vertical-align:-5px"><rect x="3" y="3" width="18" height="18" rx="4"/><path d="M12 8v8M8 12h8"/></svg>';
  var SLIDES = [
    ['🏋️', 'Your plan, every day', 'Each day tells you what to train, shows every exercise with a moving demo, and picks the right weight for you. It moves you up when you are ready.'],
    ['🏠', 'Made for your home gym', 'Pin numbers for your machine, plate setups for your dumbbells, and a coach that talks you through every set, in English or Arabic.'],
    ['🔔', 'It reminds you', 'Rest-over alerts when your phone is locked, and a reminder on training days.'],
  ];
  function welcome(changed) {
    if (code && !changed) return;
    var st = changed ? { s: 'code', i: 0, busy: '', changed: 1 } : { s: (isIos && !standalone) || (LVP.canInstall && !standalone) ? 'install' : 'intro', i: 0, busy: '' };
    var d = document.createElement('div');
    d.id = 'lvwel';
    d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true'); d.setAttribute('aria-label', 'Welcome to Liftverse');
    document.body.appendChild(d);
    var css = '<style>#lvwel{position:fixed;inset:0;z-index:200;overflow:auto;background:radial-gradient(circle at 50% 15%,#3b2a8f,#0b0f2a 70%);color:#fff;font:16px/1.45 system-ui,-apple-system,sans-serif;padding:max(24px,env(safe-area-inset-top)) 20px max(24px,env(safe-area-inset-bottom))}#lvwel .lw-bx{width:min(100%,400px);margin:0 auto;min-height:100%;display:flex;flex-direction:column;justify-content:center;text-align:center}#lvwel .lw-logo{width:76px;height:76px;border-radius:20px;margin:0 auto}#lvwel h1{margin:12px 0 4px;font-size:26px}#lvwel h2{margin:8px 0 6px;font-size:22px}#lvwel p{opacity:.88;margin:6px 0 14px}#lvwel .lw-btn{text-transform:none;letter-spacing:normal;box-shadow:none;display:block;width:100%;min-height:52px;margin:10px 0;border-radius:14px;border:0;font:inherit;font-weight:700;cursor:pointer;color:#fff}#lvwel .lw-p{background:linear-gradient(135deg,#7A5CFF,#3AA8FF)}#lvwel .lw-g{background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.22)}#lvwel .lw-t{background:none;opacity:.8;min-height:44px;text-decoration:underline}#lvwel input[type=text]{width:100%;min-height:52px;border-radius:14px;border:1px solid rgba(255,255,255,.3);background:rgba(255,255,255,.08);color:#fff;font:inherit;text-align:center;letter-spacing:.12em;text-transform:uppercase;box-sizing:border-box}#lvwel .lw-e{color:#ffb0b0;min-height:1.4em;font-size:14px}#lvwel ol{text-align:left;padding:0;margin:8px 0 14px;list-style:none;counter-reset:s}#lvwel ol li{counter-increment:s;position:relative;padding:12px 12px 12px 52px;margin:8px 0;border-radius:14px;background:rgba(255,255,255,.07)}#lvwel ol li::before{content:counter(s);position:absolute;left:12px;top:10px;width:28px;height:28px;border-radius:50%;background:#7A5CFF;display:grid;place-items:center;font-weight:800}#lvwel .lw-sl{font-size:58px;line-height:1;margin:6px 0}#lvwel .lw-dots{display:flex;gap:8px;justify-content:center;margin:12px 0}#lvwel .lw-dots i{width:8px;height:8px;border-radius:50%;background:rgba(255,255,255,.3)}#lvwel .lw-dots i.lw-on{background:#fff;width:22px;border-radius:8px}#lvwel .lw-hint{font-size:13px;opacity:.7}#lvwel label.lw-btn{line-height:52px;position:relative}#lvwel label.lw-btn input{position:absolute;inset:0;opacity:0}#lvwel .lw-arrow{font-size:28px;animation:lvb 1.2s infinite}@keyframes lvb{50%{transform:translateY(6px)}}@media (prefers-reduced-motion:reduce){#lvwel .lw-arrow{animation:none}}</style>';
    function draw() {
      var h = css + '<div class="lw-bx">';
      if (st.s === 'install') {
        h += '<img class="lw-logo" src="/icon-192.png" alt=""><h1>Install Liftverse</h1>';
        if (isIos) {
          h += '<p>Add it to your Home Screen so it opens like a normal app and can send you notifications.</p><ol>' +
            (iosOther ? '<li>Tap ' + SHARE + ' <b>Share</b> next to the address bar.</li>' : '<li>Tap ' + SHARE + ' <b>Share</b> at the bottom of Safari.</li>') +
            '<li>Scroll down and tap ' + ADD + ' <b>Add to Home Screen</b>, then <b>Add</b>.</li><li>Close Safari and open <b>Liftverse</b> from your Home Screen.</li></ol>' +
            '<p class="lw-hint">Needs iOS 16.4 or later for notifications. If you don’t see “Add to Home Screen”, open this page in Safari.</p>' + (iosOther ? '' : '<div class="lw-arrow" aria-hidden="true">⬇️</div>');
        } else {
          h += '<p>Install it so it opens like a normal app and can send you notifications.</p><button class="lw-btn lw-p" data-w="inst">⬇️ Install app</button>';
        }
        h += '<button class="lw-btn lw-t" data-w="skip">Continue in the browser for now</button>';
      } else if (st.s === 'intro') {
        var sl = SLIDES[st.i];
        h += '<div class="lw-sl" aria-hidden="true">' + sl[0] + '</div><h2>' + sl[1] + '</h2><p>' + sl[2] + '</p><div class="lw-dots" aria-hidden="true">' + SLIDES.map(function (x, k) { return '<i class="' + (k === st.i ? 'lw-on' : '') + '"></i>'; }).join('') + '</div>' +
          '<button class="lw-btn lw-p" data-w="next">' + (st.i < SLIDES.length - 1 ? 'Next' : 'Get started') + '</button><button class="lw-btn lw-t" data-w="skipi">Skip</button>';
      } else if (st.s === 'choose') {
        h += '<img class="lw-logo" src="/icon-192.png" alt=""><h1>Welcome to Liftverse</h1><p>How do you want to start?</p>' +
          '<button class="lw-btn lw-p" data-w="new">I’m new here</button><button class="lw-btn lw-g" data-w="move">I have a backup file</button><button class="lw-btn lw-g" data-w="code">I have a sync code</button>' +
          '<div class="lw-e" role="alert">' + st.busy + '</div>';
      } else if (st.s === 'move') {
        h += '<h2>Bring your data over</h2><p>Your workouts and plan move with one file.</p><ol><li>Open Liftverse where you use it now and go to <b>Plan › Data, sync &amp; backup</b>.</li><li>Tap <b>Download backup file</b> and save it (it goes to <b>Files › Downloads</b>).</li><li>Come back here and tap the button below.</li></ol>' +
          (st.made ? '<label class="lw-btn lw-p">📦 Choose the backup file<input type="file" accept=".json,application/json" data-w="file" aria-label="Choose the backup file"></label>' : '<button class="lw-btn lw-p" data-w="mknew">Create my account and choose the file</button>') +
          '<div class="lw-e" role="alert">' + st.busy + '</div><button class="lw-btn lw-t" data-w="back">Back</button>';
      } else if (st.s === 'code') {
        h += '<h2>' + (st.changed ? 'Your sync code changed' : 'Use your sync code') + '</h2><p>' + (st.changed ? 'It was changed on another phone. Type the new one from <b>Plan › Your account</b> there. Your data on this phone stays.' : 'Find it on your other phone in <b>Plan › Your account</b>.') + '</p><input type="text" id="lvcode" placeholder="XXXX-XXXX-XXXX-XXXX" autocomplete="off" autocapitalize="characters" aria-label="Sync code"><button class="lw-btn lw-p" data-w="join">Continue</button><div class="lw-e" role="alert">' + st.busy + '</div><button class="lw-btn lw-t" data-w="back">Back</button>';
      }
      d.innerHTML = h + '</div>';
      var f = d.querySelector('[data-w=file]');
      if (f) f.onchange = function () { readFile(f.files && f.files[0]); };
    }
    window.__lvwelDraw = function () { if (st.s === 'intro' && LVP.canInstall && !standalone) { st.s = 'install'; draw(); } };
    function readFile(file) {
      if (!file) return;
      var r = new FileReader();
      r.onload = function () {
        try {
          var o = JSON.parse(String(r.result));
          if (!o || o.app !== 'liftverse' || !o.state || o.state.v !== 1) throw 0;
          localStorage.setItem('liftverse.v1', JSON.stringify(o.state));
          localStorage.removeItem('liftverse.sync.v1');
          st.busy = 'Done! Opening your data…'; draw();
          setTimeout(function () { location.reload(); }, 400);
        } catch (e) { st.busy = 'That file is not a Liftverse backup. Pick the file named liftverse-backup-….json.'; draw(); }
      };
      r.readAsText(file);
    }
    d.addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-w]'); if (!b || b.dataset.w === 'file') return;
      var w = b.dataset.w;
      if (w === 'skip') { st.s = 'intro'; st.i = 0; }
      else if (w === 'inst') { LVP.install().then(function (ok) { st.s = 'intro'; draw(); }); return; }
      else if (w === 'next') { if (st.i < SLIDES.length - 1) st.i++; else st.s = 'choose'; }
      else if (w === 'skipi') st.s = 'choose';
      else if (w === 'move') { st.s = 'move'; st.busy = ''; }
      else if (w === 'code') { st.s = 'code'; st.busy = ''; }
      else if (w === 'back' && st.changed) { d.remove(); return; }
      else if (w === 'back') { st.s = 'choose'; st.busy = ''; }
      else if (w === 'new' || w === 'mknew') {
        st.busy = 'Creating your account…'; draw();
        LVP.create().then(function () {
          if (w === 'new') { location.reload(); return; }
          st.made = 1; st.busy = 'Account ready. Now choose the backup file.'; draw();
        }, function (x) { st.busy = x.message === 'full' ? 'This app already has its accounts. Use your sync code.' : 'Could not create the account. Check your connection and try again.'; draw(); });
        return;
      }
      else if (w === 'join') {
        var v = d.querySelector('#lvcode').value; st.busy = 'Checking…'; draw();
        LVP.join(v).then(function () { location.reload(); }, function () { st.busy = 'That code did not work. Check it and try again.'; draw(); var i = d.querySelector('#lvcode'); if (i) i.value = v; });
        return;
      }
      draw();
    });
    draw();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { welcome(); }); else welcome();
  // Swap the sync code a little before it runs out (after 6 months), so it never stops working.
  if (code) api('/me').then(function (d) { if (d && d.renew) rotate().catch(function () {}); }, function () {});
})();