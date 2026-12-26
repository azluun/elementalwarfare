// Elemental Duel — one process serves the page AND referees the match.
// Server is authoritative for HP, shields and element-locks so both players agree.
const http = require("http");
const fs = require("fs");
const path = require("path");
const { WebSocketServer } = require("ws");
const crypto = require("crypto");
const store = require("./storage");
const R = require("./public/rules.js");   // card data, shared with the browser
const E = require("./engine.js");         // match rules

// keep the single game process alive: one bad message or rejected promise must not drop everyone's live matches
process.on("uncaughtException", (e) => console.error("uncaughtException:", (e && e.stack) || e));
process.on("unhandledRejection", (e) => console.error("unhandledRejection:", (e && e.stack) || e));

const PORT = process.env.PORT || 3000;
const PUB = path.join(__dirname, "public");
// list every image in public/img (cached) so the client can preload them all on boot
let _imgManifest = null;
function imgManifest() {
  if (_imgManifest) return _imgManifest;
  try { _imgManifest = fs.readdirSync(path.join(PUB, "img")).filter((f) => /\.(png|webp|jpg|jpeg|gif|svg)$/i.test(f) && !f.startsWith("app-icon")); }
  catch { _imgManifest = []; }
  return _imgManifest;
}
const BUILD = (() => { // fingerprint of everything the browser downloads
  const h = crypto.createHash("sha256");
  for (const f of ["index.html", "rules.js", "sw.js"]) h.update(fs.readFileSync(path.join(PUB, f)));
  for (const f of imgManifest()) h.update(f + fs.statSync(path.join(PUB, "img", f)).size);
  return h.digest("hex").slice(0, 12);
})();
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".ico": "image/x-icon", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml", ".gif": "image/gif", ".json": "application/json", ".webmanifest": "application/manifest+json" };

// --- lightweight per-IP rate limiter for the write endpoints (a public URL can be hammered) ---
const postHits = new Map(); // ip -> recent timestamps
function rateLimited(req, max = 40, windowMs = 10000) {
  const ip = String(req.headers["x-forwarded-for"] || (req.socket && req.socket.remoteAddress) || "?").split(",")[0].trim();
  const now = Date.now();
  let arr = postHits.get(ip); if (!arr) { arr = []; postHits.set(ip, arr); }
  while (arr.length && now - arr[0] > windowMs) arr.shift();
  if (arr.length >= max) return true;
  arr.push(now);
  if (postHits.size > 5000) for (const [k, v] of postHits) if (!v.length || now - v[v.length - 1] > windowMs) postHits.delete(k); // prune stale IPs
  return false;
}
// --- presence: clients heartbeat via /stats so the menu can show a live "online" count ---
const presence = new Map(); // clientId -> lastSeen ms
function prunePresence(now) { for (const [k, t] of presence) if (now - t > 20000) presence.delete(k); }

// --- Google Sign-In (optional): if no client id is configured, the game runs guest-only ---
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "";
const DEV_EMAILS = new Set((process.env.DEV_EMAILS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)); // accounts that can equip the secret "Developer" title
let googleClient = null;
if (GOOGLE_CLIENT_ID) {
  try { const { OAuth2Client } = require("google-auth-library"); googleClient = new OAuth2Client(GOOGLE_CLIENT_ID); }
  catch (e) { console.error("google-auth-library not installed; sign-in disabled:", e.message); }
}
// Verify a Google ID token, returning its payload. Auth failures (missing/expired/invalid token, or
// sign-in not configured) are tagged status 401 so handlers can tell them apart from business errors
// (e.g. "not enough coins"), letting the client silently refresh the token and retry.
async function verifyToken(idToken) {
  if (!googleClient) { const e = new Error("sign-in not configured"); e.status = 401; throw e; }
  try {
    const ticket = await googleClient.verifyIdToken({ idToken, audience: GOOGLE_CLIENT_ID });
    return ticket.getPayload();
  } catch (e) { e.status = 401; throw e; }
}

// After Google verifies you once, matches are tied to your account by a signed session token. The secret derives
// from the storage token, so it survives redeploys without another env var to set (SESSION_SECRET overrides it).
const SECRET = process.env.SESSION_SECRET || (process.env.UPSTASH_REDIS_REST_TOKEN
  ? crypto.createHash("sha256").update("elemental-session:" + process.env.UPSTASH_REDIS_REST_TOKEN).digest("hex") : crypto.randomBytes(32).toString("hex"));
const sign = (s) => crypto.createHmac("sha256", SECRET).update(s).digest("base64url");
const makeSession = (id) => { const s = `${id}.${Date.now() + 30 * 864e5}`; return `${s}.${sign(s)}`; };
function readSession(tok) { // -> account id, or null
  const m = /^(.+)\.(\d+)\.([\w-]+)$/.exec(typeof tok === "string" ? tok : ""); if (!m || +m[2] < Date.now()) return null;
  const want = Buffer.from(sign(`${m[1]}.${m[2]}`)), got = Buffer.from(m[3]);
  return want.length === got.length && crypto.timingSafeEqual(want, got) ? m[1] : null;
}

// verify a Google ID token, then load/create that player's profile (merging any local discoveries)
async function handleAuth(req, res) {
  let body = "";
  req.on("data", (c) => { body += c; if (body.length > 1e5) req.destroy(); });
  req.on("end", async () => {
    try {
      if (!googleClient) throw new Error("sign-in not configured");
      const { idToken, discovered, name, tutorialDone } = JSON.parse(body || "{}");
      const ticket = await googleClient.verifyIdToken({ idToken, audience: GOOGLE_CLIENT_ID });
      const p = ticket.getPayload();
      const profile = (await store.getProfileAsync(p.sub)) || { id: p.sub, name: "", wins: 0, losses: 0, rating: 1000, peak: 1000, title: "", tutorialDone: false, discovered: [], coins: 0, skins: ["default"], cardSkin: "default", icons: ["default"], icon: "default", nameColors: ["default"], nameColor: "default", cardBacks: ["default"], cardBack: "default" };
      let nameTaken = false;
      if (typeof name === "string" && name.trim()) {          // a name was submitted (first login / name prompt)
        const wanted = name.trim().slice(0, 16);
        if (store.nameTaken(wanted, profile.id)) nameTaken = true;  // someone else already uses it — reject
        else profile.name = wanted;                                // unique → claim it
      }
      if (profile.rating == null) profile.rating = 1000;                 // backfill older profiles
      if (profile.peak == null) profile.peak = profile.rating;
      if (profile.title == null) profile.title = "";
      if (profile.tutorialDone == null) profile.tutorialDone = false;
      if (tutorialDone === true) profile.tutorialDone = true;            // client marks it done after the guided match
      if (profile.coins == null) profile.coins = 0;                     // coin wallet + owned/equipped cosmetics
      if (!Array.isArray(profile.skins)) profile.skins = ["default"];
      if (profile.cardSkin == null) profile.cardSkin = "default";
      if (!Array.isArray(profile.icons)) profile.icons = ["default"];
      if (profile.icon == null) profile.icon = "default";
      if (!Array.isArray(profile.nameColors)) profile.nameColors = ["default"];
      if (profile.nameColor == null) profile.nameColor = "default";
      if (!Array.isArray(profile.cardBacks)) profile.cardBacks = ["default"];
      if (profile.cardBack == null) profile.cardBack = "default";
      profile.dev = DEV_EMAILS.has((p.email || "").toLowerCase()); // refresh dev flag each login
      const merged = new Set([...(profile.discovered || []), ...(Array.isArray(discovered) ? discovered : [])]);
      profile.discovered = [...merged];
      store.saveProfile(profile.id, profile);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ profile, session: makeSession(profile.id), needsName: !profile.name, nameTaken, suggestedName: nameTaken ? name.trim().slice(0, 16) : (p.given_name || p.name || "") }));
    } catch (e) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: e.message }));
    }
  });
}

// equip a cosmetic title, but only one the player has unlocked by their peak rating
async function handleCosmetic(req, res) {
  let body = "";
  req.on("data", (c) => { body += c; if (body.length > 1e5) req.destroy(); });
  req.on("end", async () => {
    try {
      const { idToken, title } = JSON.parse(body || "{}");
      const payload = await verifyToken(idToken);
      const prof = await store.getProfileAsync(payload.sub);
      if (!prof) throw new Error("no profile");
      const peakTier = tierIndex(prof.peak || prof.rating || 1000);
      const okDev = title === "developer" && prof.dev;                            // secret title
      const okTier = TITLES[title] && TIER_IDS.indexOf(title) <= peakTier;         // earned by climbing
      if (title === "" || okDev || okTier) {
        prof.title = title || "";
        store.saveProfile(prof.id, prof);
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ profile: prof }));
      }
      throw new Error("not unlocked");
    } catch (e) {
      res.writeHead(e.status || 400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: e.message }));
    }
  });
}

// buy or equip a cosmetic (card skin or profile icon). Coins are spent server-side; no gameplay effect.
async function handleShop(req, res) {
  let body = "";
  req.on("data", (c) => { body += c; if (body.length > 1e5) req.destroy(); });
  req.on("end", async () => {
    try {
      const { idToken, action, kind, item, skin, icon, name } = JSON.parse(body || "{}");
      const payload = await verifyToken(idToken);
      const prof = await store.getProfileAsync(payload.sub);
      if (!prof) throw new Error("no profile");
      if (prof.coins == null) prof.coins = 0;
      // backfill any missing cosmetic fields
      for (const c of Object.values(COSMETICS)) { if (!Array.isArray(prof[c.owned])) prof[c.owned] = ["default"]; if (prof[c.equip] == null) prof[c.equip] = "default"; }
      if (action === "rename") { // pay coins to change your (unique) name
        const wanted = String(name || "").trim().slice(0, 16);
        if (!wanted) throw new Error("empty name");
        if (prof.coins < RENAME_COST) throw new Error("not enough coins");
        if (store.nameTaken(wanted, prof.id)) throw new Error("name taken");
        prof.coins -= RENAME_COST; prof.name = wanted;
      } else {
        const c = COSMETICS[kind] || COSMETICS.skin; // default kind = card skin (back-compat)
        const it = item != null ? item : (kind === "icon" ? icon : skin); // prefer generic `item`, fall back to legacy fields
        if (action === "buy") {
          const price = c.catalog[it];
          if (price == null) throw new Error("unknown item");
          if (prof[c.owned].includes(it)) throw new Error("already owned");
          if (prof.coins < price) throw new Error("not enough coins");
          prof.coins -= price; prof[c.owned].push(it);
        } else if (action === "equip") {
          if (it !== "default" && !prof[c.owned].includes(it)) throw new Error("not owned");
          if (c.catalog[it] == null) throw new Error("unknown item");
          prof[c.equip] = it;
        } else throw new Error("bad action");
      }
      store.saveProfile(prof.id, prof);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ profile: prof }));
    } catch (e) {
      res.writeHead(e.status || 400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: e.message }));
    }
  });
}

// dev-only profile admin: view / repair / normalize profiles. Gated by DEV_EMAILS (a signed-in dev account).
async function handleAdmin(req, res) {
  let body = "";
  req.on("data", (c) => { body += c; if (body.length > 2e5) req.destroy(); });
  req.on("end", async () => {
    try {
      const { idToken, action, id, profile } = JSON.parse(body || "{}");
      const payload = await verifyToken(idToken);
      const email = (payload.email || "").toLowerCase();
      if (!DEV_EMAILS.has(email)) throw new Error("not authorized"); // only listed dev accounts
      const ok = (obj) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
      if (action === "list") {
        const rows = store.allProfiles().map((p) => ({ id: p.id, name: p.name || "", rating: p.rating || 1000, wins: p.wins || 0, losses: p.losses || 0, coins: p.coins || 0 }));
        return ok({ profiles: rows, storage: store.mode });
      }
      if (action === "get") { return ok({ profile: await store.getProfileAsync(id) }); }
      if (action === "normalizeAll") { // re-save every profile as a clean single-line JSON string
        let n = 0; for (const p of store.allProfiles()) { store.saveProfile(p.id, p); n++; }
        return ok({ normalized: n });
      }
      if (action === "set") {
        if (!profile || typeof profile !== "object" || Array.isArray(profile)) throw new Error("profile must be an object");
        const pid = String(profile.id || id || "").trim();
        if (!pid) throw new Error("missing id");
        profile.id = pid;
        store.saveProfile(pid, profile); // writes via HSET JSON.stringify -> normalizes format
        return ok({ ok: true, profile });
      }
      throw new Error("bad action");
    } catch (e) {
      res.writeHead(e.message === "not authorized" ? 403 : (e.status || 400), { "content-type": "application/json" });
      res.end(JSON.stringify({ error: e.message }));
    }
  });
}

// --- HTTP: config + auth endpoints, then static files from public/ ---
const server = http.createServer((req, res) => {
  const url = req.url.split("?")[0];
  if (url === "/config") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ googleClientId: GOOGLE_CLIENT_ID, storage: store.mode, profiles: store.count() })); }
  if (url === "/manifest") { res.writeHead(200, { "content-type": "application/json", "cache-control": "no-cache" }); return res.end(JSON.stringify({ img: imgManifest() })); }
  if (url === "/stats") { // heartbeat + live counts for the menu's "online" badge
    const c = new URLSearchParams(req.url.split("?")[1] || "").get("c");
    const now = Date.now();
    if (c) presence.set(String(c).slice(0, 40), now);
    prunePresence(now);
    let inGame = 0; for (const r of rooms.values()) if (r.live) inGame += r.players.filter((p) => !p.isBot).length;
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-cache" });
    return res.end(JSON.stringify({ online: presence.size, searching: waiting ? 1 : 0, inGame }));
  }
  if (req.method === "POST" && (url === "/auth" || url === "/cosmetic" || url === "/shop" || url === "/admin") && rateLimited(req)) {
    res.writeHead(429, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: "rate limited — slow down" }));
  }
  if (url === "/leaderboard") {
    const top = store.allProfiles().filter((p) => p.name)
      .sort((a, b) => (b.rating || 1000) - (a.rating || 1000)).slice(0, 20)
      .map((p) => ({ name: p.name, rating: p.rating || 1000, wins: p.wins || 0, losses: p.losses || 0, icon: p.icon || "default", nameColor: p.nameColor || "default" }));
    res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ top }));
  }
  if (url === "/auth" && req.method === "POST") return handleAuth(req, res);
  if (url === "/cosmetic" && req.method === "POST") return handleCosmetic(req, res);
  if (url === "/shop" && req.method === "POST") return handleShop(req, res);
  if (url === "/admin" && req.method === "POST") return handleAdmin(req, res);
  if (url === "/sw.js") { // stamped with the build, so every deploy is a new worker and players get the "new version" prompt
    res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-cache" });
    return res.end(fs.readFileSync(path.join(PUB, "sw.js"), "utf8").replace("__BUILD__", BUILD));
  }
  let f; try { f = decodeURIComponent(url); } catch { res.writeHead(400); return res.end("bad request"); }
  if (f === "/") f = "/index.html";
  const fp = path.join(PUB, path.normalize(f).replace(/^(\.\.[/\\])+/, ""));
  if (!fp.startsWith(PUB + path.sep)) { res.writeHead(403); return res.end("no"); }
  fs.readFile(fp, (e, data) => {
    if (e) { res.writeHead(404); return res.end("not found"); }
    res.writeHead(200, { "content-type": MIME[path.extname(fp)] || "text/plain", "cache-control": f.startsWith("/img/") ? "public, max-age=3600" : "no-cache" });
    res.end(data);
  });
});

// cosmetic card-background skins unlocked with coins (value = price; 0 = free default). No gameplay effect.
const SKINS = { default:0, ember:5, ocean:5, forest:8, royal:12, rose:15, gold:20 };
// cosmetic profile icons (avatars), also coin-unlocked; purely visual
const ICONS = { default:0, flame:5, droplet:5, terra:8, gale:8, comet:12, dragon:15, monarch:20, archmage:25 };
const NAME_COLORS = { default:0, crimson:8, azure:8, mint:8, gold:10, violet:12, rose:12, sunset:15, rainbow:25 }; // recolour your name
const CARD_BACKS = { default:0, pulse:8, shimmer:12, ember:15, aurora:20 };                                       // animated face-down card backs opponents see
const RENAME_COST = 20;
// every coin-priced cosmetic catalog, keyed by shop `kind`
const COSMETICS = {
  skin:  { catalog: SKINS,        owned: "skins",      equip: "cardSkin"  },
  icon:  { catalog: ICONS,        owned: "icons",      equip: "icon"      },
  color: { catalog: NAME_COLORS,  owned: "nameColors", equip: "nameColor" },
  back:  { catalog: CARD_BACKS,   owned: "cardBacks",  equip: "cardBack"  },
};
// cosmetic progression: each tier (by rating) unlocks a title. Purely visual — no gameplay effect.
const TIER_IDS = ["wood", "bronze", "silver", "gold", "platinum", "diamond", "champion"];
const TIER_MIN = [0, 900, 1050, 1200, 1350, 1500, 1700];
const TITLES = { bronze: "Kindling", silver: "Duelist", gold: "Elementalist", platinum: "Stormcaller", diamond: "Unblockable", champion: "Grandmaster" };
function tierIndex(rating) { let i = 0; for (let k = 0; k < TIER_MIN.length; k++) if (rating >= TIER_MIN[k]) i = k; return i; }

const wss = new WebSocketServer({ server, maxPayload: 16 * 1024 });
const rooms = new Map();   // code -> { code, players, live, round, field }
const seats = new Map();   // reconnect key -> { room, p }
let waiting = null;        // one socket sitting in the matchmaking queue
const GRACE_MS = 25000;    // a dropped player has this long to come back before the match is lost
const roundSeconds = (round) => Math.min(50, 30 + (round - 1) * 3); // more mana = more to think about
const randCode = () => { let s = ""; for (let i = 0; i < 4; i++) s += "ABCDEFGHJKLMNPQRSTUVWXYZ"[crypto.randomInt(24)]; return s; };

const send = (ws, obj) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); };
const foeOf = (room, p) => room.players.find((x) => x !== p);

// what `viewer` may know: the opponent's set cards are counts only, never which cards they are
function stateFor(room, viewer) {
  return room.players.map((p) => ({
    name: p.name, hp: Math.max(0, p.hp), title: p.title, icon: p.icon, nameColor: p.nameColor, back: p.cardBack, skin: p.cardSkin, rating: p.rating,
    shields: p === viewer ? p.shields.slice() : p.shields.map(() => "?"),
    traps: p === viewer ? p.traps.slice() : p.traps.map(() => "?"),
    empower: Object.assign({}, p.empower), landscape: room.field.terrain, landscapeCard: room.field.card,
  }));
}

function makePlayer(ws, name) {
  const prof = ws.playerId ? store.getProfile(ws.playerId) : null; // only a verified session gets a profile
  const g = (k, d) => (prof && prof[k]) || d;
  return Object.assign(E.newSide(), { ws, key: crypto.randomBytes(12).toString("hex"), playerId: prof ? prof.id : null,
    name: g("name", null) || String(name || "Guest").trim().slice(0, 16) || "Guest", title: g("title", ""), icon: g("icon", "default"),
    nameColor: g("nameColor", "default"), cardBack: g("cardBack", "default"), cardSkin: g("cardSkin", "default"),
    rating: prof ? prof.rating || 1000 : null, ready: false, manaSpent: 0 });
}
function newRoom(code, extra) { const room = Object.assign({ code, players: [], live: false, field: { terrain: null, card: null } }, extra); rooms.set(code, room); return room; }
function addPlayer(ws, room, name) {
  const p = makePlayer(ws, name);
  ws.room = room; ws.me = p; room.players.push(p); seats.set(p.key, { room, p });
  send(ws, { type: "joined", slot: room.players.length - 1, code: room.code, key: p.key });
  if (room.players.length === 2) startMatch(room); else if (!room.bot) send(ws, { type: "waiting" });
}
function startMatch(room) { room.live = true; room.round = 1; beginRound(room, "start"); }

function closeRoom(room) {
  clearTimeout(room.timer); room.live = false;
  for (const p of room.players) { clearTimeout(p.dropTimer); seats.delete(p.key); if (p.ws && p.ws.room === room) { p.ws.room = null; p.ws.me = null; } }
  if (rooms.get(room.code) === room) rooms.delete(room.code);
}
// Leaving on purpose. Mid-match that is a loss, so quitting can't be used to dodge one.
function leaveRoom(ws) {
  if (waiting && waiting.ws === ws) waiting = null;
  const room = ws.room; if (!room) return;
  if (room.live) endMatch(room, room.players.indexOf(foeOf(room, ws.me)), "left"); else closeRoom(room);
}

function roundMsg(room, p, type) {
  const cap = R.carryCap(room.round + 1), left = Math.max(1, Math.round((room.deadline - Date.now()) / 1000));
  return { type, players: stateFor(room, p), round: room.round, ap: p.mana, base: R.baseMana(room.round), carried: p.carried, bonus: p.bonusIn,
    nextCap: cap, seconds: left, inv: p.inv, ready: p.ready, fatigue: R.fatigue(room.round) };
}
function beginRound(room, type) {
  const secs = roundSeconds(room.round);
  room.open = true; room.deadline = Date.now() + secs * 1000;
  for (const p of room.players) { p.ready = false; E.openRound(p, room.round); }
  for (const p of room.players) send(p.ws, roundMsg(room, p, type));
  clearTimeout(room.timer);
  room.timer = setTimeout(() => { // safety net if a client never answers
    for (const p of room.players) if (!p.ready) p.isBot ? planBot(room, p) : (p.ready = true);
    resolveRound(room);
  }, (secs + 3) * 1000);
}
function planBot(room, bot) { // sees only what a player would: HP, terrain and how many shields are set
  const foe = foeOf(room, bot), plan = E.botPlan(bot, { hp: foe.hp, shields: foe.shields.length }, room.field);
  commit(bot, plan.crafts, plan.deploys);
}
function commit(p, crafts, deploys) {
  const before = p.mana;
  Object.assign(p, E.applyPlan(p, crafts, deploys)); // inventory, plays and leftover mana all come from the server's own replay
  p.manaSpent += before - p.left; p.ready = true;
}

function resolveRound(room) {
  clearTimeout(room.timer); room.open = false;
  const events = E.resolve(room.players, room.field, room.round);
  for (const p of room.players) { // a freshly set shield stays secret from the opponent
    const me = room.players.indexOf(p);
    send(p.ws, { type: "resolve", players: stateFor(room, p), events: events.filter((e) => e.t !== "defense" || e.who === me) });
  }
  const o = E.outcome(room.players);
  if (o !== null) return endMatch(room, o === "draw" ? null : o, o !== "draw" && room.players.every((p) => p.hp <= 0) ? "overkill" : "ko");
  room.round++;
  room.timer = setTimeout(() => beginRound(room, "round"), Math.max(700, E.revealMs(events) + 300)); // clock starts after the reveal
}
function endMatch(room, winner, why) {
  if (!room.live) return;
  const w = winner === null ? null : room.players[winner], l = w && foeOf(room, w);
  const ratings = w && !room.bot ? applyRanked(w, l) : null, coins = w && !w.isBot ? awardCoins(room, w) : null;
  for (const p of room.players) // each player only ever receives their own rating and coins
    send(p.ws, { type: "over", result: !w ? "draw" : p === w ? "win" : "loss", winner: w && w.name, why, rating: ratings && ratings.get(p), coins: p === w ? coins : null });
  closeRoom(room);
}

// small coin reward for a win, scaled to reward long, hard-fought games
function awardCoins(room, winner) {
  const prof = winner.playerId && store.getProfile(winner.playerId);
  if (!prof) return null;
  const rounds = room.round, dmgTaken = R.START_HP - Math.max(0, winner.hp), mana = winner.manaSpent;
  let c = 1;
  c += rounds >= 10 ? 3 : rounds >= 7 ? 2 : rounds >= 4 ? 1 : 0;
  c += dmgTaken >= 25 ? 2 : dmgTaken >= 12 ? 1 : 0;
  c += mana >= 20 ? 2 : mana >= 12 ? 1 : 0;
  prof.coins = (prof.coins || 0) + c;
  store.saveProfile(prof.id, prof);
  return { amount: c, total: prof.coins };
}
// ELO + W/L for a finished ranked match. Needs two different signed-in accounts; returns Map(player -> {rating, delta}).
function applyRanked(winner, loser) {
  const wp = winner.playerId && store.getProfile(winner.playerId), lp = loser.playerId && store.getProfile(loser.playerId);
  if (!wp || !lp || wp.id === lp.id) return null;
  const wr = wp.rating || 1000, lr = lp.rating || 1000, d = Math.round(32 * (1 - 1 / (1 + Math.pow(10, (lr - wr) / 400))));
  wp.rating = wr + d; wp.wins = (wp.wins || 0) + 1; wp.peak = Math.max(wp.peak || 1000, wp.rating); // peak unlocks cosmetics
  lp.rating = Math.max(0, lr - d); lp.losses = (lp.losses || 0) + 1;
  store.saveProfile(wp.id, wp); store.saveProfile(lp.id, lp);
  return new Map([[winner, { rating: wp.rating, delta: d }], [loser, { rating: lp.rating, delta: lp.rating - lr }]]);
}

const backs = (kinds) => kinds.map((k) => (k === "shield" ? "shield" : "card")); // a face-down card only shows its orientation

function onMessage(ws, m) {
  if (m.type === "join" || m.type === "quickmatch" || m.type === "botmatch") {
    leaveRoom(ws);
    ws.playerId = readSession(m.session);
  }
  if (m.type === "join") {
    const code = String(m.room || "MAIN").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6) || "MAIN";
    const room = rooms.get(code) || newRoom(code);
    return room.players.length >= 2 ? send(ws, { type: "full" }) : addPlayer(ws, room, m.name);
  }
  if (m.type === "quickmatch") {
    const w = waiting;
    if (w && w.ws !== ws && w.ws.readyState === 1 && !(ws.playerId && ws.playerId === w.ws.playerId)) { // never pair an account with itself
      waiting = null;
      const room = newRoom(randCode());
      addPlayer(w.ws, room, w.name); addPlayer(ws, room, m.name);
    } else { waiting = { ws, name: m.name }; send(ws, { type: "searching" }); }
    return;
  }
  if (m.type === "botmatch") {
    const room = newRoom(randCode(), { bot: true });
    addPlayer(ws, room, m.name);
    room.players.push(Object.assign(E.newSide(), { isBot: true, name: "Elemental Bot", title: "", icon: "bot", nameColor: "default", cardBack: "default", cardSkin: "default", rating: null, ready: false, manaSpent: 0 }));
    return startMatch(room);
  }
  if (m.type === "resume") { // back after a dropped connection
    const seat = seats.get(String(m.key)); if (!seat || !seat.room.live) return send(ws, { type: "gone" });
    const { room, p } = seat, old = p.ws;
    clearTimeout(p.dropTimer);
    if (old && old !== ws) { old.room = null; old.me = null; old.close(); }
    p.ws = ws; ws.room = room; ws.me = p; ws.playerId = p.playerId;
    send(foeOf(room, p).ws, { type: "foeBack" });
    return send(ws, room.open ? roundMsg(room, p, "resumed") : { type: "resumed", players: stateFor(room, p), wait: true });
  }
  if (m.type === "leave") return leaveRoom(ws);

  const room = ws.room, me = ws.me;
  if (!room || !me || !room.live) return;
  const opp = foeOf(room, me);
  if (m.type === "forfeit") return endMatch(room, room.players.indexOf(opp), "forfeit");
  if (!room.open) return; // between rounds: a late plan must not leak into the next one
  if (m.type === "field" && !me.ready) return send(opp.ws, { type: "foeField", kinds: backs((Array.isArray(m.kinds) ? m.kinds : []).slice(0, 12)) });
  if (m.type === "unready" && me.ready) { // give the plan back while the round is still open
    Object.assign(me, me.undo); me.ready = false;
    send(opp.ws, { type: "foeField", kinds: [] });
    return send(ws, { type: "unreadyOk" });
  }
  if (m.type === "plan" && !me.ready) {
    me.undo = { inv: me.inv, left: me.left, deploys: [], manaSpent: me.manaSpent };
    commit(me, m.crafts, m.deploys);
    send(opp.ws, { type: "oppReady", kinds: backs(me.deploys.map((id) => R.CARDS[id].kind)) });
    if (opp.isBot && !opp.ready) planBot(room, opp);
    if (room.players.every((p) => p.ready)) resolveRound(room);
  }
}

wss.on("connection", (ws) => {
  ws.alive = true; ws.on("pong", () => { ws.alive = true; });
  const recent = [];
  ws.on("message", (raw) => {
    const now = Date.now(); recent.push(now);        // per-socket flood guard: drop anything past ~60 msgs / 2s
    while (now - recent[0] > 2000) recent.shift();
    if (recent.length > 60) return;
    try { const m = JSON.parse(raw); if (m && typeof m === "object") onMessage(ws, m); } // one bad message must never take down everyone's matches
    catch (err) { console.error("ws message error:", (err && err.stack) || err); }
  });
  ws.on("error", () => {});
  ws.on("close", () => {
    if (waiting && waiting.ws === ws) waiting = null;
    const room = ws.room, me = ws.me; if (!room || me.ws !== ws) return;
    if (!room.live) return closeRoom(room);
    const opp = foeOf(room, me);
    send(opp.ws, { type: "foeDrop", seconds: GRACE_MS / 1000 });
    me.dropTimer = setTimeout(() => endMatch(room, room.players.indexOf(opp), "left"), GRACE_MS);
  });
});
// a phone that lost signal never says goodbye: ping, and drop whoever stops answering
setInterval(() => wss.clients.forEach((ws) => { if (!ws.alive) return ws.terminate(); ws.alive = false; ws.ping(); }), 15000).unref();

// bind 0.0.0.0 so hosts like Render detect the open port (default bind is IPv6-only)
store.ready.then(() => server.listen(PORT, "0.0.0.0", () => console.log(`Elemental Duel listening on 0.0.0.0:${PORT}`)));
