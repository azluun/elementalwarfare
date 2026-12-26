# Elemental Duel

Online 1v1: combine the four elements into cards, then **attack** or **defend**.
One Node process serves the game *and* referees the match.

## Run it

```bash
cd elemental-duel
npm install
npm start
```

Open **http://localhost:3000**. Two ways to start a match:

- **⚔️ Find match** — matchmaking. You join a queue; the next person who clicks it
  is paired with you into a fresh room automatically. No code to share.
- **Create room / Join room** — play a *specific* friend with a shared code + link.

> Don't open `index.html` by double-clicking it — the game needs the server. Always go through `localhost:3000`.

## Do I need a separate server for matchmaking?

**No.** Matchmaking is just a waiting queue inside this same `server.js` — one
player waits, the next to click **Find match** gets paired. Nothing extra to run.

What matchmaking *does* need is for your server to be at an address strangers can
reach. Two levels:

1. **Testing right now** — a free tunnel to your PC (below). Fine while your PC is on.
2. **Always-on for real** — deploy this exact project to a free host so it has a
   stable URL that survives your PC sleeping:
   - **Render** / **Railway** / **Fly.io** — free tier, `npm start`, done. Easiest.
   - **Cloudflare** — needs the WebSocket part ported to Durable Objects (more work).

   The server code doesn't change — you just run it *there* instead of your PC, and
   everyone opens that URL. (In-memory queue means one server instance only; that's
   plenty until you have lots of concurrent players.)

## Play over the internet without deploying (tunnel)

Your PC isn't reachable from outside by default, so expose it with a free tunnel:

```bash
# option A — Cloudflare (no signup)
cloudflared tunnel --url http://localhost:3000

# option B — ngrok (free account)
ngrok http 3000
```

Either prints a public `https://…` URL. Create a room in your browser, then send
your friend **that public URL with your room code**, e.g.
`https://something.trycloudflare.com/?room=ABCD`. They open it, land straight in
your room, and the duel starts when you're both in.

## How a match works

Combine elements into cards, plan in secret, reveal together. All rules and cards are in [DESIGN.md](DESIGN.md).

## Player accounts & saved data (optional)

Sign-in is **off by default** — the game runs guest-only (type a name, no saved stats)
until you give it a Google client id. When configured, players **Sign in with Google**
and the server keeps a profile per player: **name, W/L record (ranked = human vs
human only), and discovered recipes**, saved through `storage.js`.

**Where data lives:** `storage.js` uses **Upstash Redis** when its env vars are set
(durable — survives Render redeploys), otherwise a local JSON file at
`data/profiles.json` (fine for dev; wiped by Render's free-tier redeploys). Either way
an in-memory cache serves reads synchronously.

**Make stats durable (survive deploys) — free, ~3 min:**
1. Sign up at [upstash.com](https://upstash.com) → **Create Database** → Redis → pick a region.
2. On the database page, copy **UPSTASH_REDIS_REST_URL** and **UPSTASH_REDIS_REST_TOKEN**
   (the "REST API" section).
3. Add both as env vars — locally in `.env`, and on **Render → Environment** → redeploy.

That's it; no code change. The app auto-detects the vars and switches from file to Redis.

**Secret "Developer" title:** set `DEV_EMAILS` (comma-separated) to the Google account
emails allowed to equip it — in `.env` and on Render. Those accounts see a **Developer**
title in the Titles panel; everyone else never does, and the server rejects it for
non-listed accounts.

**Turn it on — make a Google client id (~5 min, free):**
1. [console.cloud.google.com](https://console.cloud.google.com) → create a project.
2. **APIs & Services → OAuth consent screen** → External → fill the basics → add
   yourself under **Test users** (or Publish).
3. **APIs & Services → Credentials → Create credentials → OAuth client ID** →
   **Web application**.
4. Under **Authorized JavaScript origins** add both:
   - `http://localhost:3000`
   - `https://elementalwarfare.onrender.com`
5. Copy the **Client ID** (it's public — no secret needed for this flow).
6. Set it as an env var, locally and on Render:
   - Local (Git Bash): `GOOGLE_CLIENT_ID=xxxxx.apps.googleusercontent.com npm start`
   - Render: **Environment → Add** `GOOGLE_CLIENT_ID` = your client id → redeploy.

That's it — the sign-in button appears automatically once the id is set.

> Signing in gives the browser a signed session, and matches use that for ratings and coins. The signing key comes from
> the Upstash token, or from `SESSION_SECRET` if you set it. With neither, sessions end when the server restarts.

## Tweak it

- **Cards and numbers**: `public/rules.js`. The server and the browser share it, so change it once.
- **How a round resolves, and the bot**: `engine.js`.
- After a change: `npm test`, then `npm run balance` to see what it did to win rates.
