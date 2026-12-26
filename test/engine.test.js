const test = require("node:test"), assert = require("node:assert");
const E = require("../engine.js"), R = require("../public/rules.js"), { CARDS } = R;
const sides = (a = {}, b = {}) => [Object.assign(E.newSide(), a), Object.assign(E.newSide(), b)];
const field = () => ({ terrain: null, card: null });

test("the Law: every recipe's shape matches its type, and no two cards share a recipe", () => {
  const bases = (id) => R.ELEMENTS.includes(id) ? [id] : CARDS[id].recipe.flatMap(bases), seen = new Set();
  for (const id in CARDS) {
    const b = bases(id), u = new Set(b).size, key = CARDS[id].recipe.slice().sort().join("+");
    assert.equal(CARDS[id].kind, b.length === 2 ? (u === 1 ? "shield" : "attack") : u === 1 ? "landscape" : u === 2 ? "spell" : "trap", id);
    assert.ok(!seen.has(key), key); seen.add(key);
    assert.equal(CARDS[id].cost, b.length - 1 + CARDS[id].play);
  }
});
test("a plan is replayed against real mana and cards", () => {
  const [p] = sides({ mana: 2 });
  assert.deepEqual(E.applyPlan(p, [["water", "air"]], ["storm"]), { inv: {}, deploys: ["storm"], left: 0 });
  assert.deepEqual(E.applyPlan(p, [["fire", "earth"]], ["meteor"]), { inv: { meteor: 1 }, deploys: [], left: 1 }); // heavy costs 2 to play
  assert.deepEqual(E.applyPlan(p, [], Array(16).fill("meteor")).deploys, []);
  assert.deepEqual(E.applyPlan(p, [["ward", "earth"]], ["renewal"]).deploys, []);
  for (const bad of [null, "x", [null], [["__proto__", "fire"]], [[{}, []]], 5]) assert.deepEqual(E.applyPlan(p, bad, bad).deploys, []);
  assert.deepEqual(E.applyPlan(p, [], ["constructor", "__proto__"]).deploys, []);
});
test("limits on set cards", () => {
  const [p] = sides({ mana: 9, inv: { ward: 2, riptide: 2 }, shields: ["firewall", "bulwark"] });
  assert.deepEqual(E.applyPlan(p, [], ["ward", "ward", "riptide", "riptide"]).deploys, ["ward", "riptide"]);
});
test("blocking, block mana, and rites that can't be blocked", () => {
  let s = sides({ deploys: ["scald"] }, { shields: ["ward"] });
  E.resolve(s, field(), 1); assert.equal(s[1].hp, R.START_HP); assert.equal(s[1].bonus, R.BLOCK_MANA); assert.deepEqual(s[1].shields, []);
  s = sides({ deploys: ["scald", "ember"] }, { shields: ["ward"] });
  E.resolve(s, field(), 1); assert.equal(s[1].hp, R.START_HP - CARDS.scald.dmg - CARDS.ember.amt); assert.deepEqual(s[1].shields, ["ward"]); assert.deepEqual(s[0].empower, {});
});
test("terrain helps both sides; clashing landscapes cancel", () => {
  let f = field(), s = sides({ deploys: ["volcano", "scald"] }, { deploys: ["wildfire"] });
  E.resolve(s, f, 1);
  assert.equal(s[1].hp, R.START_HP - CARDS.volcano.strike - CARDS.scald.dmg - R.LAND_BONUS); assert.equal(s[0].hp, R.START_HP - CARDS.wildfire.dmg - R.LAND_BONUS);
  E.resolve(sides({ deploys: ["ocean"] }, { deploys: ["tempest"] }), f, 2); assert.equal(f.terrain, null);
});
test("each trap springs only on its own condition", () => {
  const fires = (trap, me, foe) => { const s = sides(Object.assign({ traps: [trap] }, me), foe); return E.resolve(s, field(), 1).some((e) => e.t === "trap"); };
  assert.ok(fires("riptide", {}, { deploys: ["meteor"] })); assert.ok(!fires("riptide", {}, { deploys: ["storm"] }));
  assert.ok(fires("backdraft", {}, { hp: 20, deploys: ["renewal"] })); assert.ok(!fires("backdraft", {}, { deploys: ["renewal"] }));
  assert.ok(fires("tempestsnare", { hp: R.LOW_HP - 1 }, {})); assert.ok(!fires("tempestsnare", {}, {}));
  assert.ok(fires("quicksand", {}, { left: 1 })); assert.ok(!fires("quicksand", {}, { left: 0 }));
});
test("both fall: less overkill wins, dead even is a draw", () => {
  assert.equal(E.outcome(sides({ hp: -1 }, { hp: -4 })), 0); assert.equal(E.outcome(sides({ hp: -4 }, { hp: -1 })), 1);
  assert.equal(E.outcome(sides({ hp: 0 }, { hp: 0 })), "draw"); assert.equal(E.outcome(sides()), null);
});
test("mana never drops below 1 and fatigue ends stalls", () => {
  const [p] = sides({ bonus: -9 }); E.openRound(p, 1); assert.equal(p.mana, 1);
  const s = sides(); let r = 0; while (E.outcome(s) === null && ++r < 99) E.resolve(s, field(), r); assert.ok(r < 25, "stalled to " + r);
});
test("bot plans are always legal", () => {
  for (let g = 0; g < 150; g++) { const s = sides(), f = field();
    for (let r = 1; r < 25 && E.outcome(s) === null; r++) { s.forEach((p) => E.openRound(p, r));
      const pl = s.map((p, i) => E.botPlan(p, { hp: s[1 - i].hp, shields: s[1 - i].shields.length }, f));
      s.forEach((p, i) => { const a = E.applyPlan(p, pl[i].crafts, pl[i].deploys); assert.deepEqual(a.deploys, pl[i].deploys); Object.assign(p, a); });
      E.resolve(s, f, r); } }
});
