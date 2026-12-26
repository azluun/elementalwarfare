// Balance check: plays thousands of bot duels. `npm run balance`
const E = require("../engine.js"), { CARDS, START_HP } = require("../public/rules.js");
const N = +process.argv[2] || 3000;
function duel(wa, wb, bans = [null, null], tally) {
  const s = [E.newSide(), E.newSide()], field = { terrain: null, card: null }, used = [new Set(), new Set()];
  for (let round = 1; round < 60; round++) {
    s.forEach((p) => E.openRound(p, round));
    const plans = [0, 1].map((i) => E.botPlan(s[i], { hp: s[1 - i].hp, shields: s[1 - i].shields.length }, field, [wa, wb][i]));
    plans.forEach((pl, i) => { const r = E.applyPlan(s[i], pl.crafts, bans[i] ? pl.deploys.filter((d) => d !== bans[i]) : pl.deploys); Object.assign(s[i], r); r.deploys.forEach((d) => used[i].add(d)); });
    E.resolve(s, field, round);
    const o = E.outcome(s);
    if (o !== null) {
      const w = o === "draw" ? -1 : o;
      if (tally && w >= 0) [0, 1].forEach((i) => used[i].forEach((d) => { const t = tally[d] = tally[d] || [0, 0]; t[0]++; if (i === w) t[1]++; }));
      return { w, round };
    }
  }
  return { w: -1, round: 60 };
}
const styles = { balanced: E.NEUTRAL, aggro: { attack: 1.8, shield: .5, spell: .7, land: .8, trap: .5 }, turtle: { attack: .8, shield: 1.8, spell: 1.1, land: .6, trap: 1 }, tricky: { attack: .9, shield: .8, spell: 1.5, land: 1.4, trap: 1.6 }, terrain: { attack: 1, shield: 1, spell: 1, land: 2, trap: 1 }, trapper: { attack: 1, shield: 1, spell: 1, land: 1, trap: 1.7 }, rush: { attack: 1, shield: 0, spell: 0, land: 0, trap: 0 } };
const tally = {}; let rounds = [], draws = 0, first = 0;
for (let i = 0; i < N; i++) { const r = duel(E.NEUTRAL, E.NEUTRAL, undefined, tally); rounds.push(r.round); if (r.w < 0) draws++; if (r.w === 0) first++; }
rounds.sort((a, b) => a - b);
console.log(`mirror: median ${rounds[N >> 1]} rounds (p10 ${rounds[N * .1 | 0]}, p90 ${rounds[N * .9 | 0]}), draws ${(draws / N * 100).toFixed(1)}%, slot-0 wins ${(first / (N - draws) * 100).toFixed(1)}%`);
console.log("\nwin % of row vs column");
const names = Object.keys(styles); console.log("".padEnd(10) + names.map((n) => n.padStart(10)).join(""));
for (const a of names) console.log(a.padEnd(10) + names.map((b) => { let w = 0, n = 0; for (let i = 0; i < N / 5; i++) { const r = duel(styles[a], styles[b]); if (r.w >= 0) { n++; if (r.w === 0) w++; } } return (w / n * 100).toFixed(0).padStart(10); }).join(""));
console.log("\ncard          cost  games  win% when played");
for (const [id, [n, w]] of Object.entries(tally).sort((a, b) => b[1][1] / b[1][0] - a[1][1] / a[1][0])) console.log(id.padEnd(14) + String(CARDS[id].cost).padEnd(6) + String(n).padEnd(7) + (w / n * 100).toFixed(0));
console.log("never played:", Object.keys(CARDS).filter((c) => !tally[c]).join(", ") || "none");
