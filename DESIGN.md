# Elemental Duel: rules

`public/rules.js` is the only place card data lives. The server and the browser both load it, and card text is
generated from its numbers. `engine.js` holds the match rules. `npm test` checks both; `npm run balance` plays
thousands of bot duels and prints win rates. Run both after changing a number.

## The Law of Elements
Two the same = **Defense** · two different = **Attack** · three the same = **Landscape** · a pair plus another =
**Spell** · three different = **Trap**.

## A round
Both players plan in secret, then everything resolves together: defenses are set, landscapes, spells, attacks, traps.

- 40 HP each. Base mana 2, 2, 3, 3, 4, 4… Every combine costs 1. Playing a card costs 1, or 2 for a heavy attack.
- 1 unspent mana carries over, but only into an even round.
- A defense blocks any attack sharing its element, is used up, and gives its owner 1 mana next round.
- At most 3 defenses and 2 traps set at once, and one new trap per round. The opponent sees how many, never which.
- A rite makes the next attack of its element stronger and unblockable: the answer to a wall of defenses.
- One landscape at a time, shared. If both players play different ones in the same round, they cancel.
- Both fall in the same round: whoever took less overkill wins. Dead even is a draw.
- From round 13 both players lose 1 HP a round, then 2, then 3, so no match can stall.
- Leaving a live match is a loss. A dropped connection has 25 seconds to come back.

## Cards
### Attacks
| card | recipe | mana | effect |
|---|---|---|---|
| Scald | Fire + Water | 2 | 6 damage. Blocked by Fire or Water defense |
| Storm | Water + Air | 2 | 6 damage. Blocked by Water or Air defense |
| Sandstorm | Earth + Air | 2 | 6 damage. Blocked by Earth or Air defense |
| Mudslide | Water + Earth | 3 | 10 damage. Heavy. Blocked by Water or Earth defense |
| Wildfire | Fire + Air | 3 | 10 damage. Heavy. Blocked by Fire or Air defense |
| Meteor | Fire + Earth | 3 | 10 damage. Heavy. Blocked by Fire or Earth defense |

### Defenses
| card | recipe | mana | effect |
|---|---|---|---|
| Firewall | Fire + Fire | 2 | Stays set until it blocks a Fire attack, then gives you 1 mana |
| Ward | Water + Water | 2 | Stays set until it blocks a Water attack, then gives you 1 mana |
| Bulwark | Earth + Earth | 2 | Stays set until it blocks a Earth attack, then gives you 1 mana |
| Gale Barrier | Air + Air | 2 | Stays set until it blocks a Air attack, then gives you 1 mana |

### Spells
| card | recipe | mana | effect |
|---|---|---|---|
| Renewal | Ward + Earth | 3 | Heal 8 HP |
| Ember Rite | Firewall + Air | 3 | Your next Fire attack deals +4 and can't be blocked |
| Tide Charm | Ward + Air | 3 | Your next Water attack deals +4 and can't be blocked |
| Stone Rite | Bulwark + Fire | 3 | Your next Earth attack deals +4 and can't be blocked |
| Wind Rite | Gale Barrier + Fire | 3 | Your next Air attack deals +4 and can't be blocked |
| Siphon | Firewall + Water | 3 | Deal 3. Enemy has 2 less mana next round |

### Landscapes
| card | recipe | mana | effect |
|---|---|---|---|
| Volcano | Firewall + Fire | 3 | Deal 6. Then all Fire attacks deal +2, for both players |
| Ocean | Ward + Water | 3 | Deal 6. Then all Water attacks deal +2, for both players |
| Highlands | Bulwark + Earth | 3 | Deal 6. Then all Earth attacks deal +2, for both players |
| Tempest | Gale Barrier + Air | 3 | Deal 6. Then all Air attacks deal +2, for both players |

### Traps
| card | recipe | mana | effect |
|---|---|---|---|
| Riptide | Mudslide + Air | 3 | 8 damage. Springs when enemy plays a heavy attack |
| Backdraft | Meteor + Air | 3 | 9 damage. Springs when enemy heals |
| Tempest Snare | Scald + Air | 3 | 9 damage. Springs when you are below 15 HP |
| Quicksand | Scald + Earth | 3 | 6 damage and −1 mana. Springs when enemy leaves mana unspent |
