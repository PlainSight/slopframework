// Wildbound game data: elements and their matchups, 30 critter species, their
// moves, Lodge items, gyms and badges, lane units and structures.
// The sim reads only integers: distances in sub-tiles (T per tile), times in
// ticks, percentages as whole numbers. Tables are written in tiles and
// seconds for readability and converted once by prep() below.
// Self-contained (no library import) so the sim also runs under Node tests.

export const T = 128;              // sub-tiles per tile
export const TICK_RATE = 20;       // sim ticks per second
export const TICKS_PER_TURN = 2;   // lockstep turn = 2 ticks
export const S = TICK_RATE;
export const MAP = 96;             // map size in tiles
export const TEAM_SIZE = 4;        // tamers per side (bots fill)
export const PARTY = 3;            // critters a tamer carries
export const STORAGE = 6;          // critters kept at the Lodge
export const BAG = 6;              // item slots
export const MAX_LEVEL = 20;
export const MOVE_LEVELS = [1, 3, 6, 10]; // a species learns its moves at these levels

export const TEAM_COLORS = ['#55b6ff', '#ff6a5a'];
export const TEAM_NAMES = ['Tamers', 'Finest Four'];

/** The rival tamers, one per player (the first N play). Starters by difficulty: Relaxed, Normal, Hard.
 *  They start as weak as the players (a first-stage critter at level 2); only Hard gives them a
 *  second-stage starter. Their edge comes later, from the CPU scaling curve in DIFFICULTY. */
export const RIVALS = [
  { name: 'Vesper', title: 'the Nightbloom', starters: ['Gloomoth', 'Gloomoth', 'Shadecat'] },
  { name: 'Morwen', title: 'the Pale', starters: ['Frostling', 'Frostling', 'Rimehorn'] },
  { name: 'Corvin', title: 'the Stormcrow', starters: ['Zapbug', 'Zapbug', 'Voltail'] },
  { name: 'Ignatius', title: 'the Cinder King', starters: ['Cindermouse', 'Cindermouse', 'Emberhound'] },
];
/** Tamer looks: 0-15 players (template × 4 + palette), 16-19 the Finest Four, 20-23 gym leaders, 24/25 lane trainers. */
export const LOOKS = { templates: 4, palettes: 4, rival: 16, gym: 20, cadet: 24, heir: 25 };

// --- elements ------------------------------------------------------------------------------------

export const EL = Object.freeze({ PLAIN: 0, EMBER: 1, TIDE: 2, LEAF: 3, VOLT: 4, STONE: 5, GALE: 6, FROST: 7, SHADE: 8 });
export const ELEMENTS = [
  { name: 'Plain', color: '#c8c0a8' },
  { name: 'Ember', color: '#ff7a3d' },
  { name: 'Tide', color: '#4aa8ff' },
  { name: 'Leaf', color: '#6fd34f' },
  { name: 'Volt', color: '#ffd93d' },
  { name: 'Stone', color: '#b89a6a' },
  { name: 'Gale', color: '#a6e3e9' },
  { name: 'Frost', color: '#9fe0ff' },
  { name: 'Shade', color: '#a77bdb' },
];
// Attacking element → elements it is strong against / weak against.
const STRONG = {
  [EL.EMBER]: [EL.LEAF, EL.FROST], [EL.TIDE]: [EL.EMBER, EL.STONE], [EL.LEAF]: [EL.TIDE, EL.STONE],
  [EL.VOLT]: [EL.TIDE, EL.GALE], [EL.STONE]: [EL.EMBER, EL.VOLT, EL.FROST], [EL.GALE]: [EL.LEAF, EL.SHADE],
  [EL.FROST]: [EL.LEAF, EL.GALE], [EL.SHADE]: [EL.VOLT, EL.SHADE], [EL.PLAIN]: [],
};
const WEAK = {
  [EL.EMBER]: [EL.TIDE, EL.STONE, EL.EMBER], [EL.TIDE]: [EL.TIDE, EL.LEAF], [EL.LEAF]: [EL.EMBER, EL.GALE, EL.LEAF],
  [EL.VOLT]: [EL.STONE, EL.LEAF, EL.VOLT], [EL.STONE]: [EL.LEAF], [EL.GALE]: [EL.VOLT, EL.STONE],
  [EL.FROST]: [EL.EMBER, EL.TIDE, EL.FROST], [EL.SHADE]: [EL.GALE], [EL.PLAIN]: [EL.STONE],
};
export const SUPER = 150, RESIST = 65; // damage % for strong / weak matchups
/** Damage % of an attack of element `a` against a critter of element `d`. */
export function matchup(a, d) {
  if (STRONG[a].includes(d)) return SUPER;
  if (WEAK[a].includes(d)) return RESIST;
  return 100;
}

export const RARITY = [
  { name: 'Common', color: '#d8d8d8', catch: 70, xp: 100 },
  { name: 'Uncommon', color: '#6fe37a', catch: 50, xp: 125 },
  { name: 'Rare', color: '#5ab2ff', catch: 32, xp: 150 },
  { name: 'Legendary', color: '#ffc93d', catch: 16, xp: 200 },
];

// --- moves ---------------------------------------------------------------------------------------

// kinds:
//   strike - melee hit on the target            bolt  - homing shot at the target
//   line   - skill shot towards a point         nova  - burst around the critter
//   blast  - circle at a point after `delay`    dash  - rush to the target and hit it
//   heal   - heal self and allies in `radius`   buff  - boost self and allies in `radius`
//   shield - absorb damage on self
// effects: burn [dmg% of power per s, s], slow [%, s], stun s, knock tiles, pull,
//   drain % of damage healed, weaken [def% lost, s], pierce (line passes through)
export const MV = Object.freeze({
  STRIKE: 'strike', BOLT: 'bolt', LINE: 'line', NOVA: 'nova', BLAST: 'blast', DASH: 'dash', HEAL: 'heal', BUFF: 'buff', SHIELD: 'shield',
});
const M = MV;
export const MOVES = {
  tackle: { name: 'Tackle', el: EL.PLAIN, kind: M.STRIKE, pow: 70, cd: 4, range: 1.6 },
  quickjab: { name: 'Quick Jab', el: EL.PLAIN, kind: M.DASH, pow: 60, cd: 7, range: 6 },
  screech: { name: 'Screech', el: EL.PLAIN, kind: M.NOVA, pow: 20, cd: 10, radius: 3, weaken: [25, 4] },
  rest: { name: 'Rest', el: EL.PLAIN, kind: M.HEAL, heal: 30, cd: 18, radius: 0 },
  swiftstar: { name: 'Swift Star', el: EL.PLAIN, kind: M.BOLT, pow: 65, cd: 4, range: 6 },

  emberspit: { name: 'Ember Spit', el: EL.EMBER, kind: M.BOLT, pow: 65, cd: 4, range: 6, burn: [10, 3] },
  flamedash: { name: 'Flame Dash', el: EL.EMBER, kind: M.DASH, pow: 80, cd: 8, range: 6, burn: [10, 3] },
  heatwave: { name: 'Heat Wave', el: EL.EMBER, kind: M.NOVA, pow: 85, cd: 11, radius: 3, burn: [8, 3] },
  kindle: { name: 'Kindle', el: EL.EMBER, kind: M.BUFF, cd: 16, radius: 0, buff: { atk: 30, dur: 6 } },
  inferno: { name: 'Inferno', el: EL.EMBER, kind: M.BLAST, pow: 150, cd: 18, range: 7, radius: 2.6, delay: 0.5, burn: [12, 4] },
  solarflare: { name: 'Solar Flare', el: EL.EMBER, kind: M.BLAST, pow: 220, cd: 20, range: 8, radius: 3.4, delay: 0.7, burn: [15, 4] },

  bubble: { name: 'Bubble', el: EL.TIDE, kind: M.BOLT, pow: 55, cd: 4, range: 6, slow: [25, 2] },
  splashjet: { name: 'Splash Jet', el: EL.TIDE, kind: M.LINE, pow: 85, cd: 7, range: 8, width: 0.7, pierce: true },
  soothingrain: { name: 'Soothing Rain', el: EL.TIDE, kind: M.HEAL, heal: 22, cd: 16, radius: 5 },
  tidalcrash: { name: 'Tidal Crash', el: EL.TIDE, kind: M.BLAST, pow: 135, cd: 16, range: 6, radius: 2.4, delay: 0.5, knock: 2 },
  maelstrom: { name: 'Maelstrom', el: EL.TIDE, kind: M.NOVA, pow: 170, cd: 18, radius: 4, pull: true, slow: [40, 2] },

  leafdart: { name: 'Leaf Dart', el: EL.LEAF, kind: M.BOLT, pow: 60, cd: 4, range: 6 },
  vinesnare: { name: 'Vine Snare', el: EL.LEAF, kind: M.LINE, pow: 50, cd: 10, range: 8, width: 0.6, stun: 1.4 },
  sporecloud: { name: 'Spore Cloud', el: EL.LEAF, kind: M.BLAST, pow: 40, cd: 14, range: 6, radius: 2.2, delay: 0.4, stun: 1.6 },
  bloom: { name: 'Bloom', el: EL.LEAF, kind: M.HEAL, heal: 25, cd: 15, radius: 4 },
  thornstorm: { name: 'Thorn Storm', el: EL.LEAF, kind: M.NOVA, pow: 140, cd: 16, radius: 3.4, slow: [30, 2] },

  spark: { name: 'Spark', el: EL.VOLT, kind: M.BOLT, pow: 65, cd: 4, range: 6 },
  staticfield: { name: 'Static Field', el: EL.VOLT, kind: M.NOVA, pow: 75, cd: 10, radius: 3, slow: [35, 2] },
  overcharge: { name: 'Overcharge', el: EL.VOLT, kind: M.BUFF, cd: 16, radius: 4, buff: { atk: 15, spd: 30, dur: 5 } },
  thunderlance: { name: 'Thunder Lance', el: EL.VOLT, kind: M.LINE, pow: 140, cd: 14, range: 9, width: 0.8, pierce: true, stun: 0.6 },
  stormcall: { name: 'Storm Call', el: EL.VOLT, kind: M.BLAST, pow: 200, cd: 20, range: 8, radius: 3.4, delay: 0.8, stun: 1.2 },

  pebbletoss: { name: 'Pebble Toss', el: EL.STONE, kind: M.BOLT, pow: 60, cd: 4, range: 5.5 },
  rockslam: { name: 'Rock Slam', el: EL.STONE, kind: M.STRIKE, pow: 95, cd: 9, range: 1.8, stun: 0.8 },
  harden: { name: 'Harden', el: EL.STONE, kind: M.SHIELD, shield: 30, cd: 16, dur: 5 },
  quake: { name: 'Quake', el: EL.STONE, kind: M.NOVA, pow: 140, cd: 16, radius: 3.6, slow: [40, 2] },

  gust: { name: 'Gust', el: EL.GALE, kind: M.LINE, pow: 60, cd: 6, range: 7, width: 0.8, knock: 2 },
  wingcut: { name: 'Wing Cut', el: EL.GALE, kind: M.STRIKE, pow: 80, cd: 6, range: 1.8 },
  tailwind: { name: 'Tailwind', el: EL.GALE, kind: M.BUFF, cd: 15, radius: 5, buff: { spd: 40, dur: 5 } },
  cyclone: { name: 'Cyclone', el: EL.GALE, kind: M.BLAST, pow: 130, cd: 16, range: 7, radius: 2.6, delay: 0.5, pull: true },

  iceshard: { name: 'Ice Shard', el: EL.FROST, kind: M.BOLT, pow: 60, cd: 4, range: 6, slow: [20, 2] },
  frostbreath: { name: 'Frost Breath', el: EL.FROST, kind: M.LINE, pow: 90, cd: 9, range: 6, width: 1.2, pierce: true, slow: [40, 2.5] },
  icewall: { name: 'Ice Wall', el: EL.FROST, kind: M.SHIELD, shield: 25, cd: 14, dur: 5 },
  blizzard: { name: 'Blizzard', el: EL.FROST, kind: M.BLAST, pow: 150, cd: 17, range: 7, radius: 3, delay: 0.6, slow: [50, 2.5] },

  shadowclaw: { name: 'Shadow Claw', el: EL.SHADE, kind: M.STRIKE, pow: 80, cd: 5, range: 1.8, drain: 30 },
  hex: { name: 'Hex', el: EL.SHADE, kind: M.BOLT, pow: 50, cd: 6, range: 6, weaken: [30, 4] },
  nightmare: { name: 'Nightmare', el: EL.SHADE, kind: M.BLAST, pow: 60, cd: 14, range: 6, radius: 2.2, delay: 0.4, stun: 1.6 },
  souldrain: { name: 'Soul Drain', el: EL.SHADE, kind: M.STRIKE, pow: 125, cd: 13, range: 3, drain: 60 },
  eclipse: { name: 'Eclipse', el: EL.SHADE, kind: M.NOVA, pow: 190, cd: 20, radius: 4, drain: 40, weaken: [30, 4] },
};

// --- species -------------------------------------------------------------------------------------

// role: base stats by shape. melee/ranged sets the basic attack range.
const ROLE = {
  tank: { hp: 135, atk: 85, def: 140, spd: 90, range: 0 },
  bruiser: { hp: 115, atk: 100, def: 110, spd: 100, range: 0 },
  striker: { hp: 95, atk: 120, def: 85, spd: 112, range: 0 },
  ranged: { hp: 90, atk: 110, def: 85, spd: 100, range: 1 },
  support: { hp: 100, atk: 90, def: 100, spd: 100, range: 1 },
};
const RAR_MUL = [100, 118, 138, 165];
const BASE = { hp: 120, atk: 20, def: 12, spd: 22 }; // spd in sub-tiles per tick (≈3.4 tiles/s)

/** [name, element, rarity, role, moves, blurb] */
const SPECIES_RAW = [
  ['Pipkit', EL.PLAIN, 0, 'striker', ['tackle', 'quickjab', 'screech', 'rest'], 'A curious fox cub that darts through the grass.'],
  ['Burrowl', EL.PLAIN, 0, 'ranged', ['swiftstar', 'screech', 'gust', 'rest'], 'A round little owl that naps in old burrows.'],
  ['Mossmole', EL.LEAF, 0, 'bruiser', ['leafdart', 'vinesnare', 'bloom', 'thornstorm'], 'Grows a leafy tuft on sunny days.'],
  ['Puddlepup', EL.TIDE, 0, 'bruiser', ['bubble', 'splashjet', 'soothingrain', 'tidalcrash'], 'Shakes off water like a sprinkler.'],
  ['Cindermouse', EL.EMBER, 0, 'ranged', ['emberspit', 'flamedash', 'heatwave', 'inferno'], 'Its tail flickers brighter when it is happy.'],
  ['Zapbug', EL.VOLT, 0, 'ranged', ['spark', 'staticfield', 'overcharge', 'thunderlance'], 'Hums quietly; touching it tingles.'],
  ['Pebblit', EL.STONE, 0, 'tank', ['pebbletoss', 'harden', 'rockslam', 'quake'], 'Mistaken for a rock until it blinks.'],
  ['Breezel', EL.GALE, 0, 'striker', ['gust', 'wingcut', 'tailwind', 'cyclone'], 'Rides the wind between treetops.'],
  ['Frostling', EL.FROST, 0, 'ranged', ['iceshard', 'frostbreath', 'icewall', 'blizzard'], 'A tiny snow spirit that never melts.'],
  ['Gloomoth', EL.SHADE, 0, 'ranged', ['hex', 'nightmare', 'shadowclaw', 'souldrain'], 'Drawn to lanterns, then puts them out.'],
  ['Snailstem', EL.LEAF, 0, 'tank', ['leafdart', 'harden', 'sporecloud', 'bloom'], 'Carries a sapling on its shell.'],
  ['Minnowink', EL.TIDE, 0, 'striker', ['bubble', 'quickjab', 'splashjet', 'tidalcrash'], 'Hops between puddles faster than you would think.'],
  ['Emberhound', EL.EMBER, 1, 'striker', ['flamedash', 'emberspit', 'kindle', 'heatwave'], 'Loyal, loud and always warm.'],
  ['Voltail', EL.VOLT, 1, 'striker', ['spark', 'quickjab', 'overcharge', 'thunderlance'], 'Stores lightning in its fluffy tail.'],
  ['Boulderback', EL.STONE, 1, 'tank', ['rockslam', 'harden', 'pebbletoss', 'quake'], 'Rolls into a ball when startled.'],
  ['Gustling', EL.GALE, 1, 'ranged', ['gust', 'swiftstar', 'tailwind', 'cyclone'], 'A hawk chick with a fierce stare.'],
  ['Rimehorn', EL.FROST, 1, 'bruiser', ['iceshard', 'rockslam', 'frostbreath', 'blizzard'], 'Its antlers frost over at dawn.'],
  ['Shadecat', EL.SHADE, 1, 'striker', ['shadowclaw', 'quickjab', 'hex', 'souldrain'], 'Seen only out of the corner of your eye.'],
  ['Lilypadder', EL.TIDE, 1, 'support', ['bubble', 'soothingrain', 'vinesnare', 'tidalcrash'], 'Sings at night from its lily pad.'],
  ['Thornbear', EL.LEAF, 1, 'tank', ['tackle', 'vinesnare', 'harden', 'thornstorm'], 'Gentle, unless you step on its berries.'],
  ['Flarefly', EL.EMBER, 1, 'support', ['emberspit', 'kindle', 'heatwave', 'inferno'], 'Swarms of them light up summer nights.'],
  ['Magmaw', EL.EMBER, 2, 'tank', ['flamedash', 'rockslam', 'heatwave', 'inferno'], 'A lava lizard that sleeps in hot springs.'],
  ['Tidalisk', EL.TIDE, 2, 'ranged', ['splashjet', 'bubble', 'tidalcrash', 'maelstrom'], 'A river serpent that guards deep pools.'],
  ['Oakenward', EL.LEAF, 2, 'support', ['vinesnare', 'bloom', 'harden', 'thornstorm'], 'An old stump that wandered off one day.'],
  ['Stormwing', EL.VOLT, 2, 'ranged', ['spark', 'gust', 'overcharge', 'thunderlance'], 'Thunder follows wherever it flies.'],
  ['Frostfang', EL.FROST, 2, 'striker', ['iceshard', 'quickjab', 'frostbreath', 'blizzard'], 'A pale wolf of the high passes.'],
  ['Nightveil', EL.SHADE, 2, 'ranged', ['hex', 'nightmare', 'souldrain', 'eclipse'], 'A drifting veil with two bright eyes.'],
  ['Solarion', EL.EMBER, 3, 'bruiser', ['flamedash', 'kindle', 'heatwave', 'solarflare'], 'Said to carry a piece of the sun in its mane.'],
  ['Tempestral', EL.VOLT, 3, 'ranged', ['spark', 'staticfield', 'tailwind', 'stormcall'], 'Its wingbeats roll like distant thunder.'],
  ['Eclipsar', EL.SHADE, 3, 'striker', ['shadowclaw', 'nightmare', 'souldrain', 'eclipse'], 'Appears only when the moon hides the sun.'],
];

export const SPECIES = SPECIES_RAW.map(([name, el, rarity, role, moves, blurb], id) => {
  const r = ROLE[role], m = RAR_MUL[rarity];
  return {
    id, name, el, rarity, role, moves, blurb,
    hp: Math.round((BASE.hp * r.hp * m) / 10000),
    atk: Math.round((BASE.atk * r.atk * m) / 10000),
    def: Math.round((BASE.def * r.def * m) / 10000),
    spd: Math.round((BASE.spd * r.spd) / 100) + rarity,
    ranged: !!r.range,
  };
});
export const SPECIES_BY_NAME = Object.fromEntries(SPECIES.map((s) => [s.name, s.id]));
/** Starters a tamer may pick in the lobby. */
export const STARTERS = [SPECIES_BY_NAME.Cindermouse, SPECIES_BY_NAME.Puddlepup, SPECIES_BY_NAME.Mossmole];

/** Stat at a level: +12% hp, +9% atk, +8% def of the base per level. */
export function statAt(base, level, growth) { return base + Math.trunc((base * (level - 1) * growth) / 100); }
export const GROWTH = { hp: 12, atk: 9, def: 8 };
/** XP to go from level L to L + 1. */
export const xpToNext = (L) => 80 + 70 * L;
/** XP a defeated critter of level L gives (split among nearby enemy critters). */
export const xpFor = (L, rarity) => Math.trunc(((24 + 12 * L) * RARITY[rarity].xp) / 100);

export const MELEE_RANGE = 1.0;  // tiles (gap between bodies)
export const RANGED_RANGE = 3.2;
export const ATTACK_CD = 1.2;    // s
export const DMG_PCT = 31;       // all critter damage, % (two weak critters take ~20 s to settle a 1v1)
export const MOVE_RANGE_PCT = 70; // move ranges, % of the listed values
export const TOWERS_ATTACK = false; // academies, Beacons and base Lodges never deal damage: only critters do

// --- items ---------------------------------------------------------------------------------------

// Orbs are priced so an average player can afford a Lure Orb about four minutes in.
// kind: orb (capture, mult = catch rate %), potion (heal %), revive, held (passive while carried)
export const ITEMS = [
  { name: 'Lure Orb', kind: 'orb', cost: 800, mult: 100, stack: 3, tip: 'Throw at a weakened wild critter to catch it. Used up even if it fails.' },
  { name: 'Silver Orb', kind: 'orb', cost: 1400, mult: 160, stack: 3, tip: 'A better chance to catch. Used up even if it fails.' },
  { name: 'Gold Orb', kind: 'orb', cost: 2400, mult: 250, stack: 3, tip: 'A much better chance to catch. Used up even if it fails.' },
  { name: 'Star Orb', kind: 'orb', cost: 4200, mult: 500, stack: 3, tip: 'For rare and legendary critters. Used up even if it fails.' },
  { name: 'Potion', kind: 'potion', cost: 50, heal: 35, stack: 5, tip: 'Heals a critter by 35%.' },
  { name: 'Super Potion', kind: 'potion', cost: 150, heal: 75, stack: 5, tip: 'Heals a critter by 75%.' },
  { name: 'Revive', kind: 'revive', cost: 220, stack: 3, tip: 'Wakes a fainted critter with half its health.' },
  { name: 'Power Band', kind: 'held', cost: 750, atk: 12, tip: 'Party attack +12%.' },
  { name: 'Iron Shell', kind: 'held', cost: 750, def: 15, tip: 'Party defence +15%.' },
  { name: 'Swift Feather', kind: 'held', cost: 600, spd: 12, tip: 'Party and tamer speed +12%.' },
  { name: 'Lucky Clover', kind: 'held', cost: 500, xp: 30, tip: 'Party experience +30%.' },
  { name: 'Focus Lens', kind: 'held', cost: 850, cdr: 15, tip: 'Party move cooldowns -15%.' },
  { name: 'Vital Charm', kind: 'held', cost: 700, hp: 15, tip: 'Party health +15%.' },
  { name: 'Amulet Coin', kind: 'held', cost: 450, gold: 2, tip: '+2 gold per second.' },
];
export const IT = Object.freeze({ LURE: 0, SILVER: 1, GOLD_ORB: 2, STAR: 3, POTION: 4, SUPER: 5, REVIVE: 6 });
export const SELL_PCT = 50;
/** Seconds after buying an orb before the Lodges will sell you another (any kind). */
export const CATCH_HP = 40;      // wild critters below this health % can be caught
// Low-level wild critters are easy: catchable at any health up to level CATCH_ANY_LEVEL, and a bonus
// catch chance (%) by level (index = level) on top of the health-based chance.
export const CATCH_ANY_LEVEL = 2;
export const CATCH_LOW_LEVEL = [0, 60, 40, 20, 10];
export const ORB_RANGE = 7;      // tiles from the tamer
export const THROW_RANGE = 7;    // sending a critter out
export const RECALL_RANGE = 14;
export const COMMAND_RANGE = 10; // a tamer gives moves and orders to critters this close
export const HEAL_RANGE = 4;     // walking this close to the base Lodge's healing machine heals the party in its orbs
export const LEASH = 11;         // critters drift back to a tamer this far away
export const SHOP_RANGE = 6;     // from a Lodge

// --- gyms ----------------------------------------------------------------------------------------

export const GYMS = [
  { name: 'Cinder Gym', el: EL.EMBER, badge: 'Blaze Badge', bonus: { atk: 10 }, tip: 'Critters deal 10% more damage.', team: ['Cindermouse', 'Emberhound', 'Magmaw'] },
  { name: 'Brook Gym', el: EL.TIDE, badge: 'Wave Badge', bonus: { hp: 12 }, tip: 'Critters have 12% more health.', team: ['Minnowink', 'Lilypadder', 'Tidalisk'] },
  { name: 'Grove Gym', el: EL.LEAF, badge: 'Grove Badge', bonus: { xp: 25 }, tip: 'Critters gain 25% more experience.', team: ['Snailstem', 'Thornbear', 'Oakenward'] },
  { name: 'Spark Gym', el: EL.VOLT, badge: 'Spark Badge', bonus: { spd: 8, cdr: 10 }, tip: 'Critters are 8% faster and recover moves 10% sooner.', team: ['Zapbug', 'Voltail', 'Stormwing'] },
];
export const GYM_LEVEL = (minutes) => 5 + Math.trunc(minutes / 2);   // leader critters' level
export const GYM_REOPEN = 5 * 60;     // s before a gym can be challenged again (by the other side)
export const BADGE_GOLD = 250;

// --- lanes, structures, economy ------------------------------------------------------------------

// Lane trainers: each side's academies house a fixed roster of young trainers, each with one Plain
// critter. At every wave call, rested trainers march down their lane behind their critter. When it
// is knocked out they walk back to their academy (or, if it has fallen, the nearest one still
// standing on their side, else the base) and rest before marching again.
export const LANE_UNITS = ['Pipkit', 'Burrowl'];   // melee, ranged (both Plain)
export const LANE_TRAINERS = 6;  // per lane per side, half homed at each academy
export const TRAINER = { spd: 24, rest: 6, follow: 1.6, radius: 0.3 }; // rest s at the academy
export const LANE_LEVEL = (minutes) => 2 + Math.trunc((minutes * 3) / 4);
export const LANE_STATS = { hp: 135, atk: 125, def: 120 }; // % of a normal critter's stats at that level
export const ACADEMY_LEVEL = 1;  // lane critters gain a level per enemy academy their side has taken
export const OVERTIME = 40;      // minutes: base Lodges stop defending and Beacons take 50% more damage
export const WAVE_EVERY = 30;    // s
export const FIRST_WAVE = 20;    // s
export const ACADEMY = { hp: [3600, 5000], dmg: 70, dmgGrow: 6, range: 7, cd: 1.1, radius: 1.1, def: 20, heal: 3, healRange: 5 }; // dmgGrow per minute; heal % per s to friendly critters within healRange tiles
// Each academy's resident leader keeps a strong critter on guard (by team, then lane * 2 + tier - 1).
// It stands by the academy, engages enemies within `sight`, chases up to `leash` and returns after `respawn` s.
export const GUARD = {
  lvl: 4, sight: 5, leash: 6, respawn: 60,
  species: [['Boulderback', 'Thornbear', 'Lilypadder', 'Gustling'], ['Shadecat', 'Rimehorn', 'Voltail', 'Emberhound']],
};
export const WILD_STATS = { hp: 58, atk: 52, def: 80 }; // % for common (rarity 0) wild critters: easy early fights
export const BEACON = { hp: 10000, def: 25, radius: 1.8, dmg: 90, range: 7 };
export const TAMER = { hp: 420, hpGrow: 25, spd: 25, radius: 0.35, respawn: 8, respawnGrow: 1 }; // hpGrow / respawnGrow per minute
export const ORB_REGEN = 60;     // s for a critter resting in its orb to heal from empty to full
export const START_GOLD = 300;
export const PASSIVE_GOLD = 2;   // per second
export const BOUNTY = { lane: 15, wild: 20, wildPerLevel: 4, critter: 45, tamer: 120, tower: 200, beacon: 0 };
export const XP_RANGE = 10;      // tiles
export const WILD_RESPAWN = 45;  // s
export const LEGEND_FIRST = 12 * 60, LEGEND_EVERY = 8 * 60;
// The Finest Four's gold and experience rates (% of a player's): [at the start, at RAMP minutes and after],
// rising linearly in between, so they start level with the players and pull ahead in the late game.
export const DIFFICULTY = [
  { name: 'Relaxed', cpuGold: [60, 85], cpuXp: [60, 85], think: 10 },
  { name: 'Normal', cpuGold: [85, 120], cpuXp: [85, 120], think: 6 },
  { name: 'Hard', cpuGold: [100, 145], cpuXp: [100, 145], think: 4 },
];
export const CPU_RAMP = 25; // minutes

// --- conversion to sim units ---------------------------------------------------------------------

const tiles = (v) => Math.round((v || 0) * T);
const secs = (v) => Math.round((v || 0) * S);
for (const [key, m] of Object.entries(MOVES)) {
  if (m.range) m.range = (m.range * MOVE_RANGE_PCT) / 100;
  Object.assign(m, {
    key, rangeT: tiles(m.range), radiusT: tiles(m.radius), widthT: tiles(m.width), cdT: secs(m.cd), delayT: secs(m.delay),
    stunT: secs(m.stun), knockT: tiles(m.knock), durT: secs(m.dur),
    burnT: m.burn ? [m.burn[0], secs(m.burn[1])] : null, slowT: m.slow ? [m.slow[0], secs(m.slow[1])] : null,
    weakenT: m.weaken ? [m.weaken[0], secs(m.weaken[1])] : null,
    buffT: m.buff ? { ...m.buff, durT: secs(m.buff.dur) } : null,
  });
}
/** Does the move need a target unit, a point, or nothing? */
export function moveTarget(mv) {
  switch (mv.kind) {
    case MV.STRIKE: case MV.BOLT: case MV.DASH: return 'unit';
    case MV.LINE: case MV.BLAST: return 'point';
    default: return 'none';
  }
}
