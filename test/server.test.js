const test = require("node:test"), assert = require("node:assert"), { spawn } = require("node:child_process"), crypto = require("node:crypto"), fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const WebSocket = require("ws"), PORT = 3199, SECRET = "test", U = `http://127.0.0.1:${PORT}`;
const session = (id, exp = Date.now() + 1e6, key = SECRET) => { const s = `${id}.${exp}`; return `${s}.${crypto.createHmac("sha256", key).update(s).digest("base64url")}`; };
let srv;
test.before(async () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ed-")), "p.json");
  fs.writeFileSync(f, JSON.stringify({ a: { id: "a", name: "Ann", rating: 1000, coins: 0 }, b: { id: "b", name: "Bob", rating: 1000, coins: 0 } }));
  srv = spawn("node", ["server.js"], { cwd: path.join(__dirname, ".."), env: { ...process.env, PORT, SESSION_SECRET: SECRET, DATA_FILE: f, UPSTASH_REDIS_REST_URL: "" } });
  for (let i = 0; i < 50; i++) { try { await fetch(U + "/config"); return; } catch { await new Promise((r) => setTimeout(r, 100)); } }
});
test.after(() => srv.kill());
async function client() {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`), log = [], waits = [];
  ws.on("message", (d) => { const m = JSON.parse(d); log.push(m); for (const w of waits.slice()) if (w.t === m.type) { waits.splice(waits.indexOf(w), 1); w.r(m); } });
  await new Promise((r) => ws.on("open", r));
  return { ws, log, send: (o) => ws.send(JSON.stringify(o)), next: (t) => new Promise((r, x) => { waits.push({ t, r }); setTimeout(() => x(new Error("no " + t)), 9000).unref(); }) };
}
async function duel(room, sa = session("a"), sb = session("b")) {
  const a = await client(), b = await client(), st = [a.next("start"), b.next("start")];
  const ja = a.next("joined"); a.send({ type: "join", room, name: "x", session: sa }); a.key = (await ja).key;
  b.send({ type: "join", room, name: "y", session: sb }); [a.start, b.start] = await Promise.all(st); return [a, b];
}
const board = async () => Object.fromEntries((await (await fetch(U + "/leaderboard")).json()).top.map((p) => [p.name, p]));

test("hidden cards stay hidden, server inventory is authoritative", async () => {
  const [a, b] = await duel("SECRET");
  assert.equal(a.start.players[0].name, "Ann");
  const ra = a.next("resolve"), rb = b.next("resolve"), nb = b.next("round");
  a.send({ type: "plan", crafts: [["water", "water"]], deploys: ["ward"] });
  b.send({ type: "plan", crafts: [], deploys: Array(9).fill("meteor") });
  const [ea, eb] = await Promise.all([ra, rb]);
  assert.deepEqual(ea.players[0].shields, ["ward"]); assert.deepEqual(eb.players[0].shields, ["?"]);
  assert.ok(!JSON.stringify(b.log).includes("ward"), "opponent was told which shield"); assert.equal(ea.players[0].hp, 40);
  assert.equal((await nb).carried, 1);
  const over = a.next("over"); b.send({ type: "leave" }); const o = await over;
  assert.equal(o.result, "win"); assert.equal(o.why, "left"); assert.equal(o.rating.delta, 16);
  assert.ok(!JSON.stringify([a.log, b.log]).match(/"id":/), "account ids leaked");
  const lb = await board(); assert.equal(lb.Ann.rating, 1016); assert.equal(lb.Bob.rating, 984); a.ws.close(); b.ws.close();
});
test("forged or expired sessions play as unranked guests", async () => {
  const before = await board();
  const [a, b] = await duel("FORGE", session("a", undefined, "wrong"), session("b", 1000));
  assert.equal(a.start.players[0].rating, null); assert.equal(a.start.players[1].rating, null);
  const o = a.next("over"); b.send({ type: "forfeit" }); assert.equal((await o).rating, null); assert.deepEqual(await board(), before); a.ws.close(); b.ws.close();
});
test("a dropped player can resume the same match", async () => {
  const [a, b] = await duel("DROP"); const d = b.next("foeDrop"); a.ws.terminate(); await d;
  const a2 = await client(), back = b.next("foeBack"), res = a2.next("resumed"); a2.send({ type: "resume", key: a.key });
  const m = await res; await back; assert.equal(m.round, 1); assert.equal(m.ap, 2);
  const over = b.next("over"); a2.send({ type: "forfeit" }); assert.equal((await over).result, "win");
  const g = a2.next("gone"); a2.send({ type: "resume", key: a.key }); await g; a2.ws.close(); b.ws.close();
});
test("unready gives the plan back; junk is survived; sw.js is stamped", async () => {
  const [a, b] = await duel("UNDO"); const u = a.next("unreadyOk");
  a.send({ type: "plan", crafts: [["fire", "water"]], deploys: ["scald"] }); a.send({ type: "unready" }); await u;
  for (const x of ["{", "null", "5", '{"type":"plan","crafts":{"a":1},"deploys":7}']) (await client()).ws.send(x);
  const r = b.next("resolve"); a.send({ type: "plan", crafts: [["water", "air"]], deploys: ["storm"] }); b.send({ type: "plan" });
  assert.equal((await r).players[1].hp, 34);
  assert.match(await (await fetch(U + "/sw.js")).text(), /"ed-[0-9a-f]{12}"/); assert.equal((await fetch(U + "/%")).status, 400); a.ws.close(); b.ws.close();
});
