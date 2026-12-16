# Liftverse

A gamified gym app that runs on your phone as a Home Screen web app, with a tiny
[Cloudflare Worker](https://developers.cloudflare.com/workers/) behind it.

- **Daily plan:** what to train today, with a moving demo for every exercise and the weight to use.
  It moves you up (progressive overload) when you hit the top of the rep range.
- **Talking coach:** pick a coach personality (English or Arabic). It counts you through sets and rest.
- **Your own gym:** describe your equipment, pin-stack machines and adjustable dumbbell plates, or scan
  the room with photos and let the AI list the machines it sees.
- **Meals:** log meals by chatting or with a food photo; protein and calorie targets.
- **Health checklist:** your own editable checklist.
- **Phone notifications:** "rest over" when the phone is locked, and a reminder on training days.
- **Sync and backups:** one private sync code per account; the same data on all your phones.
  Download a backup file or CSV any time.

The AI features (coach chat, meal logging, equipment scan) use
[Workers AI](https://developers.cloudflare.com/workers-ai/) on your own Cloudflare account and its free daily allowance.

## Deploy your own (Cloudflare)

You need a free Cloudflare account and Node.js 20 or later.

```bash
git clone https://github.com/<you>/liftverse.git
cd liftverse
npm install
npx wrangler login
```

Open `wrangler.jsonc` and set:

| Setting | What to put |
|---|---|
| `name` | Any Worker name. Your app will be at `https://<name>.<your-subdomain>.workers.dev`. |
| `PUSH_SUBJECT` | Your Worker's https address (or `mailto:you@example.com`). Push services use it as a contact. |
| `SIGNUP_OPEN` | Leave `"1"` for now. |
| `MAX_ACCOUNTS` | The most accounts that can ever be made (default 3). |

Then:

```bash
npm test          # build checks, push encryption, reminders
npx wrangler deploy
```

Open the address that `wrangler deploy` prints, on your phone.

1. **iPhone:** in Safari tap Share, then **Add to Home Screen**, and open Liftverse from the Home Screen
   (iOS 16.4 or later is needed for notifications). **Android:** tap **Install app**.
2. Tap **I'm new here**. The app makes your account and shows a private sync code in **Plan › Your account**.
   On another phone, choose **I have a sync code**.
3. **Close sign-up:** once everyone who should have an account has one, set `SIGNUP_OPEN` to `"0"` and run
   `npx wrangler deploy` again. Otherwise anyone who finds your address can make an account and use your
   Workers AI allowance.

Sync codes last 180 days and are swapped for a new one automatically before they expire.

### Daily backups (optional)

Your data lives in Durable Objects. To also keep a daily copy for 30 days in D1:

```bash
npx wrangler d1 create liftverse-backups
```

Uncomment the `d1_databases` and `triggers` lines at the end of `wrangler.jsonc`, paste the `database_id`
the command printed, and deploy again. The app's **Plan › Data** screen can then list and restore them.

### Local development

```bash
npx wrangler dev --local   # then open http://localhost:8787 (AI calls need the deployed Worker)
```

## How it is built

| Path | What it is |
|---|---|
| `src/app.html` | The whole app (HTML, CSS and one inline script). Edit this file. |
| `tools/build-pwa.mjs` | Writes `public/index.html` and `public/_headers` (CSP with the script's hash). Run `npm run build` after editing `src/app.html`. |
| `public/lv-pwa.js` | Gives the app its storage, AI and download functions through the Worker, plus the account screen, push and rest timer. |
| `public/sw.js` | Service worker: offline shell and push display. Bump `CACHE_VERSION` when you change it, `lv-pwa.js` or the manifest. |
| `src/worker.js` | API, one Durable Object per account (`Hub`), sign-up counter (`Root`). |
| `src/push.js` | Web Push (RFC 8291 and 8292) with Web Crypto only. Each account makes its own VAPID keys; no secrets in git. |
| `src/remind.js` | Works out which workout reminders are due (pure functions, tested). |
| `src/backup.js` | Daily D1 snapshots and restore. |

`npm test` checks that `public/index.html` matches `src/app.html`, that the CSP hash is right, the push
encryption against the RFC test vector, and the reminder logic.

Note: the app script talks to storage and AI through a `window.claude.use(...)` interface because it was
first written as a Claude artifact; `public/lv-pwa.js` provides that interface on top of the Worker.

## Exercise photos (optional)

The app shows an animated figure for each exercise. It can show two-frame photos instead, but none are
included here because their licence could not be confirmed. If you have photos you are allowed to use:

1. Put them in `public/ph/` as `<name>.jpg`. The names the app looks for are in the `PHM` table in `src/app.html`.
2. Set `var PHOTOS=true;` in `src/app.html`, run `npm run build`, and deploy.

## Privacy

Each account's data (workouts, meals, checklist) is stored only in your own Cloudflare account. The meal and
coach features send the relevant text or photo to Workers AI in your account. Nothing is sent anywhere else
except the Google Fonts stylesheet.

## Not medical advice

Liftverse gives general training and nutrition suggestions. Talk to a doctor before starting a new training or
diet plan, and stop any exercise that causes pain.

## Licence

[MIT](LICENSE). Third-party parts are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
