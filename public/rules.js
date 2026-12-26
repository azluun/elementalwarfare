/* The one source of truth for every card. server.js requires this file and the browser loads it,
   so what a card says is always what it does. Numbers were tuned with `npm run balance`. */
(function (root, make) {
  const R = make();
  if (typeof module === "object" && module.exports) module.exports = R; else root.RULES = R;
})(typeof self !== "undefined" ? self : this, function () {
  const ELEMENTS = ["fire", "water", "earth", "air"];
  const START_HP = 40, BLOCK_MANA = 1, LAND_BONUS = 2, LOW_HP = 15, HEAVY = 3;
  const MAX_SHIELDS = 3, MAX_TRAPS = 2;   // set cards you can have waiting on the board
  const FATIGUE_ROUND = 13;               // from here both duelists lose 1, then 2, then 3… HP a round

  // THE LAW OF ELEMENTS — recipe shape decides the type:
  //   X+X Defense · X+Y Attack · X+X+X Landscape · X+X+Y Spell · X+Y+Z Trap
  // play = mana to play it from your hand (every combine costs 1 on top of that)
  const CARDS = {
    scald:       { em:"♨️", name:"Scald",         kind:"attack", el:["fire","water"],  dmg:6,  play:1, recipe:["fire","water"] },
    storm:       { em:"⛈️", name:"Storm",         kind:"attack", el:["water","air"],   dmg:6,  play:1, recipe:["water","air"] },
    sandstorm:   { em:"🌫️", name:"Sandstorm",     kind:"attack", el:["earth","air"],   dmg:6,  play:1, recipe:["earth","air"] },
    mudslide:    { em:"🏞️", name:"Mudslide",      kind:"attack", el:["water","earth"], dmg:10, play:2, recipe:["water","earth"] },
    wildfire:    { em:"🔥", name:"Wildfire",      kind:"attack", el:["fire","air"],    dmg:10, play:2, recipe:["fire","air"] },
    meteor:      { em:"☄️", name:"Meteor",        kind:"attack", el:["fire","earth"],  dmg:10, play:2, recipe:["fire","earth"] },

    firewall:    { em:"🧱", name:"Firewall",      kind:"shield", el:["fire"],  play:1, recipe:["fire","fire"] },
    ward:        { em:"🛡️", name:"Ward",          kind:"shield", el:["water"], play:1, recipe:["water","water"] },
    bulwark:     { em:"⛰️", name:"Bulwark",       kind:"shield", el:["earth"], play:1, recipe:["earth","earth"] },
    galebarrier: { em:"🌬️", name:"Gale Barrier",  kind:"shield", el:["air"],   play:1, recipe:["air","air"] },

    renewal:     { em:"🌿", name:"Renewal",       kind:"spell", el:["water"], heal:8, play:1, recipe:["ward","earth"] },
    ember:       { em:"🔥", name:"Ember Rite",    kind:"spell", el:["fire"],  empower:"fire",  amt:4, play:1, recipe:["firewall","air"] },
    tide:        { em:"💧", name:"Tide Charm",    kind:"spell", el:["water"], empower:"water", amt:4, play:1, recipe:["ward","air"] },
    stone:       { em:"🪨", name:"Stone Rite",    kind:"spell", el:["earth"], empower:"earth", amt:4, play:1, recipe:["bulwark","fire"] },
    wind:        { em:"🍃", name:"Wind Rite",     kind:"spell", el:["air"],   empower:"air",   amt:4, play:1, recipe:["galebarrier","fire"] },
    siphon:      { em:"🩸", name:"Siphon",        kind:"spell", el:["fire"],  burn:2, drain:3, play:1, recipe:["firewall","water"] },

    volcano:     { em:"🌋", name:"Volcano",       kind:"landscape", el:["fire"],  terrain:"fire", strike:6,  play:1, recipe:["firewall","fire"] },
    ocean:       { em:"🌊", name:"Ocean",         kind:"landscape", el:["water"], terrain:"water", strike:6, play:1, recipe:["ward","water"] },
    highlands:   { em:"🏔️", name:"Highlands",     kind:"landscape", el:["earth"], terrain:"earth", strike:6, play:1, recipe:["bulwark","earth"] },
    tempest:     { em:"🌪️", name:"Tempest",       kind:"landscape", el:["air"],   terrain:"air", strike:6,   play:1, recipe:["galebarrier","air"] },

    riptide:     { em:"🫧", name:"Riptide",       kind:"trap", el:["water","earth","air"], retaliate:8, cond:"heavy", play:1, recipe:["mudslide","air"] },
    backdraft:   { em:"💥", name:"Backdraft",     kind:"trap", el:["fire","earth","air"],  retaliate:9, cond:"heal",  play:1, recipe:["meteor","air"] },
    tempestsnare:{ em:"🕸️", name:"Tempest Snare", kind:"trap", el:["fire","water","air"],  retaliate:9, cond:"lowHp", play:1, recipe:["scald","air"] },
    quicksand:   { em:"🕳️", name:"Quicksand",     kind:"trap", el:["fire","water","earth"],retaliate:6, burn:1, cond:"bank", play:1, recipe:["scald","earth"] },
  };
  const NAME = { fire:"Fire", water:"Water", earth:"Earth", air:"Air" };
  const COND = {
    heavy: "enemy plays a heavy attack",
    heal:  "enemy heals",
    lowHp: "you are below " + LOW_HP + " HP",
    bank:  "enemy leaves mana unspent",
  };
  // rules text is generated from the numbers, so it can never drift away from them
  function describe(c) {
    if (c.kind === "attack") return (c.play > 1 ? "Heavy. " : "") + "Blocked by " + c.el.map((e) => NAME[e]).join(" or ") + " defense";
    if (c.kind === "shield") return "Stays set until it blocks a " + NAME[c.el[0]] + " attack, then gives you " + BLOCK_MANA + " mana";
    if (c.heal) return "Heal " + c.heal + " HP";
    if (c.empower) return "Your next " + NAME[c.empower] + " attack deals +" + c.amt + " and can't be blocked";
    if (c.kind === "spell") return "Deal " + c.drain + ". Enemy has " + c.burn + " less mana next round";
    if (c.kind === "landscape") return "Deal " + c.strike + ". Then all " + NAME[c.terrain] + " attacks deal +" + LAND_BONUS + ", for both players";
    return "Springs when " + COND[c.cond];
  }
  const RECIPE = {};
  for (const id in CARDS) {
    const c = CARDS[id];
    c.info = describe(c);
    RECIPE[c.recipe.slice().sort().join("+")] = id;
  }
  const combine = (a, b) => RECIPE[[a, b].sort().join("+")] || null;
  // full mana price of a card made from nothing: every combine in its tree, plus playing it
  const crafts = (id) => CARDS[id] ? 1 + CARDS[id].recipe.reduce((n, r) => n + crafts(r), 0) : 0;
  for (const id in CARDS) CARDS[id].cost = crafts(id) + CARDS[id].play;

  // base mana grows every 2 rounds; 1 unspent mana carries, but only INTO an even round
  const baseMana = (round) => 2 + Math.floor((round - 1) / 2);
  const carryCap = (round) => (round % 2 === 0 ? 1 : 0);
  const fatigue = (round) => Math.max(0, round - FATIGUE_ROUND + 1);

  return { ELEMENTS, NAME, COND, CARDS, RECIPE, combine, baseMana, carryCap, fatigue,
    START_HP, BLOCK_MANA, LAND_BONUS, LOW_HP, HEAVY, MAX_SHIELDS, MAX_TRAPS, FATIGUE_ROUND };
});
