// Pure match rules: no sockets, no timers. server.js drives it, and the tests and balance simulation reuse it.
const R = require("./public/rules.js");
const { CARDS } = R;
const isBase = (x) => R.ELEMENTS.includes(x);

const newSide = () => ({ hp: R.START_HP, shields: [], traps: [], empower: {}, inv: {}, mana: 0, bonus: 0, left: 0, deploys: [] });

// Open a round for one side: base mana + what it banked + blocks/burns from last round (never below 1).
function openRound(p, round) {
  p.carried = Math.min(p.left, R.carryCap(round));
  p.bonusIn = p.bonus;
  p.mana = Math.max(1, R.baseMana(round) + p.carried + p.bonus);
  p.bonus = 0; p.left = p.mana; p.deploys = [];
}

// Replay a client's plan against the inventory and mana the SERVER knows about. Anything it can't
// afford or doesn't own is dropped, so a tampered client gains nothing.
function applyPlan(p, crafts, deploys) {
  let mana = p.mana; const inv = Object.assign({}, p.inv), out = [];
  for (const pair of (Array.isArray(crafts) ? crafts : []).slice(0, 32)) {
    if (!Array.isArray(pair) || pair.length !== 2 || mana < 1) break;
    const [a, b] = pair.map(String), id = R.combine(a, b);
    if (!id) break;
    const need = {};
    for (const x of [a, b]) if (!isBase(x)) need[x] = (need[x] || 0) + 1;
    if (Object.keys(need).some((k) => (inv[k] || 0) < need[k])) break;
    for (const k in need) inv[k] -= need[k];
    inv[id] = (inv[id] || 0) + 1; mana--;
  }
  let shields = p.shields.length, traps = p.traps.length, newTrap = false;
  for (const x of (Array.isArray(deploys) ? deploys : []).slice(0, 32)) {
    const id = String(x), c = Object.prototype.hasOwnProperty.call(CARDS, id) ? CARDS[id] : null;
    if (!c || !(inv[id] > 0) || c.play > mana) continue;
    if (c.kind === "shield" && shields >= R.MAX_SHIELDS) continue;
    if (c.kind === "trap" && (newTrap || traps >= R.MAX_TRAPS)) continue;
    if (c.kind === "shield") shields++;
    if (c.kind === "trap") { traps++; newTrap = true; }
    inv[id]--; mana -= c.play; out.push(id);
  }
  for (const k in inv) if (!(inv[k] > 0)) delete inv[k];
  return { inv, deploys: out, left: mana };
}

// Resolve a round. Returns the events in the order the client shows them; every hp change is in here.
function resolve(sides, field, round) {
  const ev = [], pairs = [[0, 1], [1, 0]];
  const of = (i, kind) => sides[i].deploys.filter((id) => CARDS[id].kind === kind);
  const hit = (i, n) => { sides[i].hp -= n; }; // may go below 0: overkill breaks the tie when both fall
  const healed = [false, false];
  for (const i of [0, 1]) for (const id of of(i, "shield")) { sides[i].shields.push(id); ev.push({ t: "defense", who: i, card: id }); }
  // terrain first, then spells, so both already count for this round's attacks
  const lands = [0, 1].flatMap((i) => of(i, "landscape").map((id) => ({ i, id })));
  for (const { i, id } of lands) { field.terrain = CARDS[id].terrain; field.card = id; hit(1 - i, CARDS[id].strike); ev.push({ t: "landscape", who: i, card: id, element: field.terrain, dmg: CARDS[id].strike }); }
  // both reshaped the field in the same round → they cancel out, so slot order never decides it
  if (new Set(lands.map((l) => l.i)).size === 2 && new Set(lands.map((l) => CARDS[l.id].terrain)).size > 1) {
    field.terrain = null; field.card = null; ev.push({ t: "cancel" });
  }
  for (const [i, j] of pairs) for (const id of of(i, "spell")) {
    const c = CARDS[id], p = sides[i], e = { t: "spell", who: i, card: id };
    if (c.heal) { const b = p.hp; p.hp = Math.min(R.START_HP, p.hp + c.heal); e.heal = p.hp - b; if (e.heal) healed[i] = true; }
    if (c.empower) { p.empower[c.empower] = (p.empower[c.empower] || 0) + c.amt; e.empower = c.empower; e.amt = c.amt; }
    if (c.drain) { hit(j, c.drain); e.dmg = c.drain; }
    if (c.burn) { sides[j].bonus -= c.burn; e.burn = c.burn; }
    ev.push(e);
  }
  for (const [i, j] of pairs) for (const id of of(i, "attack")) {
    const c = CARDS[id], p = sides[i], foe = sides[j];
    const charged = c.el.filter((x) => p.empower[x]);
    const s = charged.length ? -1 : foe.shields.findIndex((x) => c.el.includes(CARDS[x].el[0]));
    if (s >= 0) {
      const [by] = foe.shields.splice(s, 1);
      foe.bonus += R.BLOCK_MANA;
      ev.push({ t: "attack", who: i, card: id, blocked: true, by, mana: R.BLOCK_MANA });
      continue;
    }
    let emp = 0; for (const x of charged) { emp += p.empower[x]; delete p.empower[x]; }
    const land = c.el.includes(field.terrain) ? R.LAND_BONUS : 0, dmg = c.dmg + land + emp;
    hit(j, dmg);
    ev.push({ t: "attack", who: i, card: id, blocked: false, dmg, land, emp });
  }
  for (const i of [0, 1]) sides[i].traps.push(...of(i, "trap"));
  // every condition is read before any trap fires, so two traps can't chain off each other
  const met = pairs.map(([i, j]) => ({
    heavy: of(j, "attack").some((id) => CARDS[id].cost >= R.HEAVY), heal: healed[j],
    lowHp: sides[i].hp < R.LOW_HP, bank: sides[j].left > 0,
  }));
  for (const [i, j] of pairs) sides[i].traps = sides[i].traps.filter((id) => {
    const c = CARDS[id]; if (!met[i][c.cond]) return true;
    hit(j, c.retaliate); if (c.burn) sides[j].bonus -= c.burn;
    ev.push({ t: "trap", who: i, card: id, dmg: c.retaliate, burn: c.burn || 0 });
    return false;
  });
  const f = R.fatigue(round);
  if (f && sides.every((s) => s.hp > 0)) { hit(0, f); hit(1, f); ev.push({ t: "fatigue", dmg: f }); }
  return ev;
}

// null while both stand, else 0 | 1, or "draw". Both down in one round → whoever took less overkill wins.
function outcome([a, b]) {
  if (a.hp > 0 && b.hp > 0) return null;
  return a.hp === b.hp ? "draw" : a.hp > b.hp ? 0 : 1;
}

// How long the client's reveal of these events takes (ms) — the next round must not start its clock before that.
const SHOW_MS = { landscape: 2320, spell: 2320, trap: 2420, fatigue: 1500, cancel: 1300, defense: 0 };
const revealMs = (ev) => { const n = ev.reduce((t, e) => t + (e.t === "attack" ? (e.blocked ? 2620 : 2360) : SHOW_MS[e.t]), 0); return n ? n + 820 : 0; };

// ---- bot: values what it can afford from what a player could see, then plays the best bundle (with noise) ----
// Combines needed to hold `id`, using up what's in inv. Mutates inv.
function buildFrom(inv, id) {
  if (isBase(id)) return [];
  if (inv[id] > 0) { inv[id]--; return []; }
  const [a, b] = CARDS[id].recipe, steps = [...buildFrom(inv, a), ...buildFrom(inv, b)];
  return [...steps, [a, b]];
}
function value(id, me, foe, field, w) {
  const c = CARDS[id], pass = Math.pow(0.5, foe.shields), land = c.el.includes(field.terrain) ? R.LAND_BONUS : 0;
  if (c.kind === "attack") {
    const emp = c.el.reduce((n, x) => n + (me.empower[x] || 0), 0), d = c.dmg + land + emp;
    return (d >= foe.hp ? 30 : d) * (emp ? 1 : pass) * w.attack;
  }
  if (c.kind === "shield") return me.shields.includes(id) || me.shields.length >= R.MAX_SHIELDS ? 0 : (6 - me.shields.length * 1.5) * w.shield;
  if (c.heal) return Math.min(c.heal, R.START_HP - me.hp) * (me.hp < 15 ? 1.4 : 0.9) * w.spell;
  if (c.empower) return (me.empower[c.empower] ? 1 : c.amt + foe.shields * 4) * w.spell;
  if (c.drain) return (c.drain >= foe.hp ? 30 : c.drain + c.burn * 2) * w.spell;
  if (c.kind === "landscape") return (c.strike >= foe.hp ? 30 : c.strike + (field.terrain === c.terrain ? 0 : 2)) * w.land;
  if (me.traps.length >= R.MAX_TRAPS || me.traps.includes(id)) return 0;
  return ({ heavy: 7, heal: foe.hp < 22 ? 7 : 3, lowHp: me.hp < 20 ? 8 : 3, bank: 6 })[c.cond] * w.trap;
}
const NEUTRAL = { attack: 1, shield: 1, spell: 1, land: 1, trap: 1 };
function botPlan(me, foe, field, w = NEUTRAL, noise = 0.35, rnd = Math.random) {
  let mana = me.mana; const inv = Object.assign({}, me.inv), crafts = [], deploys = [];
  const view = Object.assign({}, me, { shields: me.shields.slice(), traps: me.traps.slice() });
  let trapped = false;
  for (;;) {
    let best = null;
    for (const id in CARDS) {
      const kind = CARDS[id].kind;
      if ((kind === "trap" && trapped) || (kind === "landscape" && deploys.some((d) => CARDS[d].kind === kind))) continue;
      const t = Object.assign({}, inv), steps = buildFrom(t, id), cost = steps.length + CARDS[id].play;
      if (cost > mana) continue;
      const score = value(id, view, foe, field, w) / cost * (1 - noise + rnd() * noise * 2);
      if (score > 0 && (!best || score > best.score)) best = { id, steps, cost, score, inv: t };
    }
    if (!best) break;
    crafts.push(...best.steps); deploys.push(best.id); mana -= best.cost;
    for (const k in inv) delete inv[k]; Object.assign(inv, best.inv);
    if (CARDS[best.id].kind === "shield") view.shields.push(best.id);
    if (CARDS[best.id].kind === "trap") { view.traps.push(best.id); trapped = true; }
  }
  return { crafts, deploys };
}

module.exports = { newSide, openRound, applyPlan, resolve, outcome, revealMs, botPlan, NEUTRAL };
