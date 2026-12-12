// Thornwood game data: heroes and their abilities, items (with recipes),
// creeps, jungle neutrals, towers. Everything the sim reads is an integer:
// distances in sub-tiles (T per tile), times in ticks, speeds in sub-tiles
// per tick, percentages as whole numbers.
// Self-contained (no library import) so the sim also runs under Node tests.

export const T = 128;              // sub-tiles per tile
export const TICK_RATE = 20;       // sim ticks per second
export const TICKS_PER_TURN = 2;   // lockstep turn = 2 ticks
export const S = TICK_RATE;        // ticks per second, for readability
export const MAP = 96;             // map size in tiles
export const MAX_LEVEL = 12;
export const ITEM_SLOTS = 4;
export const TEAM_SIZE = 3;

/** Total XP needed to reach level i + 1. */
export const XP_LEVELS = [0, 200, 480, 840, 1280, 1800, 2400, 3080, 3840, 4680, 5600, 6600];

export const START_GOLD = 600;
export const PASSIVE_GOLD_TICKS = 10;   // +1 gold every 10 ticks (2/s)
export const WAVE_EVERY = 30 * S;
export const FIRST_WAVE = 3 * S;
export const SHOP_RANGE = 9 * T;        // from the fountain
export const XP_RANGE = 12 * T;         // creep/hero deaths share XP with enemy heroes this close
export const RESPAWN = (level) => (4 + 2 * level) * S;
export const SELL_PCT = 50;

export const TEAM_COLORS = ['#4fa3ff', '#ff5d5d'];
export const TEAM_NAMES = ['Sylvan', 'Ember'];
export const LANES = ['top', 'mid', 'bot'];

// Ability kinds (see sim.js cast()).
export const A = Object.freeze({
  NUKE: 'nuke',       // target enemy: damage (projectile or instant), stun, slow, execute, blink-to-target
  LINE: 'line',       // skill shot towards a point; `hit` picks what happens to the first enemy it meets
  AREA: 'area',       // ground target circle after a delay
  NOVA: 'nova',       // circle around the caster
  BLINK: 'blink',     // teleport to a point
  DASH: 'dash',       // rush to a point, hitting enemies on the way
  CHARGE: 'charge',   // rush to an enemy unit, then hit it
  BUFF: 'buff',       // timed stats on self
  HEAL: 'heal',       // ally (or self)
  SHIELD: 'shield',   // ally damage absorb
  ZONE: 'zone',       // lasting circle: damage enemies / heal allies each second
});

/**
 * Ability fields; per-level values are arrays of 3 (R: 3 ranks at 6, 9, 12).
 * cd in seconds, mana, range/radius/width in tiles × T, stun/slowDur/dur/delay in seconds.
 */
// build: items a bot buys, in order (a recipe is bought whole once affordable).
// skills: basic ability priority for bots (R is always taken when possible).
// Skill-shot effects (A.LINE, field `hit`):
//   pierce - passes through, hitting every enemy in its path
//   pull   - drags the first enemy hit back to the caster
//   blast  - explodes on the first enemy hit, damaging everything within `radius`
//   sleep  - the first enemy hit falls asleep (a stun)
//   knock  - hurls the first enemy hit `push` sub-tiles further along
//   jump   - the caster steps through the shadows to the first enemy hit
export const SHOT = Object.freeze({ PIERCE: 'pierce', PULL: 'pull', BLAST: 'blast', SLEEP: 'sleep', KNOCK: 'knock', JUMP: 'jump' });

const ab = (o) => ({
  range: 0, radius: 0, width: 0, speed: 0, delay: 0, dur: [0, 0, 0], dmg: [0, 0, 0], stun: [0, 0, 0],
  slow: 0, slowDur: 0, magic: true, ...o,
});

// Hero attack: range in sub-tiles (melee ~ 1.3 tiles), bat = base attack time in ticks,
// proj = projectile speed (0 = melee). hpr/mpr: tenths of a point per second.
export const HEROES = [
  {
    name: 'Bramblewarden', role: 'Tank', melee: true, blurb: 'Armoured guardian of the old oaks. Charges in, roots the enemy team in place.',
    hp: 640, hpL: 92, mana: 260, manaL: 26, dmg: 50, dmgL: 4, armor: 5, armorL: 1, range: 170, bat: 34, proj: 0, ms: 19, hpr: 25, mpr: 10,
    look: 'warden',
    abilities: [
      ab({ name: 'Thorn Slam', kind: A.NOVA, radius: 330, cd: [9, 8, 7], mana: [90, 100, 110], dmg: [80, 140, 200], slow: 30, slowDur: 2, tip: 'Slams the ground: damages and slows nearby enemies.' }),
      ab({ name: 'Vine Lash', kind: A.LINE, hit: SHOT.PULL, range: 1000, width: 70, speed: 75, cd: [16, 14, 12], mana: [100, 110, 120], dmg: [70, 120, 170], stun: [0.6, 0.8, 1], tip: 'Skill shot: a thorned vine that drags the first enemy hit back to the warden.' }),
      ab({ name: 'Barkskin', kind: A.BUFF, cd: [18, 17, 16], mana: [70, 70, 70], dur: [8, 8, 8], buff: { armor: [6, 9, 12], hpr: [40, 70, 100] }, tip: 'Bark armour: bonus armour and health regeneration.' }),
      ab({ name: 'Rootquake', kind: A.NOVA, radius: 460, cd: [80, 70, 60], mana: [150, 200, 250], dmg: [160, 260, 360], stun: [1.5, 2, 2.5], ult: true, tip: 'Roots erupt around the warden, stunning every enemy nearby.' }),
    ],
    build: [4, 11, 15, 12],
    skills: [1, 0, 2],
  },
  {
    name: 'Ashfeather', role: 'Marksman', melee: false, blurb: 'Swift archer of the canopy. Long range, piercing arrows, a storm to finish fights.',
    hp: 470, hpL: 70, mana: 300, manaL: 30, dmg: 46, dmgL: 5, armor: 2, armorL: 1, range: 640, bat: 32, proj: 60, ms: 19, hpr: 15, mpr: 10,
    look: 'archer',
    abilities: [
      ab({ name: 'Piercing Arrow', kind: A.LINE, hit: SHOT.PIERCE, range: 1300, width: 90, speed: 90, cd: [10, 9, 8], mana: [90, 100, 110], dmg: [100, 170, 240], magic: false, slow: 25, slowDur: 1.5, tip: 'Skill shot: an arrow that pierces every enemy in a line and slows them.' }),
      ab({ name: 'Swift Draw', kind: A.BUFF, cd: [16, 15, 14], mana: [60, 60, 60], dur: [6, 6, 6], buff: { as: [40, 65, 90] }, tip: 'Greatly increased attack speed.' }),
      ab({ name: 'Feather Leap', kind: A.BLINK, range: 600, cd: [16, 14, 12], mana: [60, 60, 60], tip: 'Leaps a short distance.' }),
      ab({ name: 'Arrowstorm', kind: A.ZONE, range: 1200, radius: 400, cd: [80, 70, 60], mana: [150, 200, 250], dur: [3, 3, 3], dmg: [90, 140, 190], slow: 25, ult: true, tip: 'Arrows rain on an area: damage every second and a slow.' }),
    ],
    build: [4, 10, 14, 12],
    skills: [0, 1, 2],
  },
  {
    name: 'Mossmage', role: 'Mage', melee: false, blurb: 'Hermit sorcerer of the deep moss. Snares, bolts and a meteor that ends arguments.',
    hp: 450, hpL: 64, mana: 420, manaL: 46, dmg: 40, dmgL: 3, armor: 1, armorL: 1, range: 580, bat: 34, proj: 45, ms: 18, hpr: 12, mpr: 18,
    look: 'mage',
    abilities: [
      ab({ name: 'Spark Bolt', kind: A.LINE, hit: SHOT.BLAST, range: 950, width: 60, speed: 60, radius: 220, cd: [8, 7, 6], mana: [100, 115, 130], dmg: [110, 180, 250], stun: [0.3, 0.4, 0.5], tip: 'Skill shot: a bolt of living light that bursts on the first enemy it hits, damaging and stunning everything nearby.' }),
      ab({ name: 'Bramble Snare', kind: A.AREA, range: 800, radius: 260, delay: 0.5, cd: [13, 12, 11], mana: [110, 120, 130], dmg: [60, 100, 140], stun: [1, 1.3, 1.6], tip: 'Brambles burst from the ground and hold enemies in place.' }),
      ab({ name: 'Glimmer Step', kind: A.BLINK, range: 750, cd: [18, 15, 12], mana: [70, 70, 70], tip: 'Teleports a short distance.' }),
      ab({ name: 'Cataclysm', kind: A.AREA, range: 950, radius: 360, delay: 1, cd: [80, 70, 60], mana: [175, 225, 275], dmg: [280, 420, 560], ult: true, tip: 'Calls down a falling star after a moment: huge damage.' }),
    ],
    build: [4, 13, 15, 11],
    skills: [0, 1, 2],
  },
  {
    name: 'Fernsong', role: 'Support', melee: false, blurb: 'Druid who sings the forest awake. Heals, shields and lulls enemies to sleep.',
    hp: 500, hpL: 72, mana: 380, manaL: 42, dmg: 38, dmgL: 3, armor: 2, armorL: 1, range: 580, bat: 34, proj: 45, ms: 18, hpr: 15, mpr: 16,
    look: 'druid',
    abilities: [
      ab({ name: 'Mending Light', kind: A.HEAL, range: 720, cd: [10, 9, 8], mana: [80, 95, 110], dmg: [120, 190, 260], tip: 'Heals an ally (or yourself).' }),
      ab({ name: 'Thorn Ward', kind: A.SHIELD, range: 720, cd: [14, 13, 12], mana: [80, 80, 80], dur: [6, 6, 6], dmg: [100, 170, 240], tip: 'Shields an ally from damage.' }),
      ab({ name: 'Dream Seed', kind: A.LINE, hit: SHOT.SLEEP, range: 1050, width: 60, speed: 55, cd: [15, 14, 13], mana: [100, 105, 110], dmg: [50, 75, 100], stun: [1.6, 2.1, 2.6], tip: 'Skill shot: a drifting seed that puts the first enemy it touches to sleep.' }),
      ab({ name: 'Grove Sanctuary', kind: A.ZONE, radius: 460, cd: [90, 80, 70], mana: [175, 225, 275], dur: [5, 5, 5], heal: [60, 100, 140], slow: 30, self: true, ult: true, tip: 'A sacred grove grows around you: heals allies each second and slows enemies.' }),
    ],
    build: [4, 13, 15, 11],
    skills: [0, 1, 2],
  },
  {
    name: 'Tusk', role: 'Bruiser', melee: true, blurb: 'Boar-blooded berserker. Gores, stampedes and heals by fighting.',
    hp: 600, hpL: 96, mana: 240, manaL: 22, dmg: 56, dmgL: 5, armor: 4, armorL: 1, range: 170, bat: 34, proj: 0, ms: 19, hpr: 22, mpr: 8,
    look: 'boar',
    abilities: [
      ab({ name: 'Boulder Toss', kind: A.LINE, hit: SHOT.KNOCK, range: 850, width: 80, speed: 65, push: 380, cd: [10, 9, 8], mana: [80, 85, 90], dmg: [80, 130, 180], slow: 35, slowDur: 2, magic: false, tip: 'Skill shot: a hurled boulder that knocks the first enemy hit flying, then slows it.' }),
      ab({ name: 'Frenzy', kind: A.BUFF, cd: [18, 17, 16], mana: [60, 60, 60], dur: [7, 7, 7], buff: { as: [30, 45, 60], ls: [15, 20, 25] }, tip: 'Attack speed and lifesteal.' }),
      ab({ name: 'Stampede', kind: A.DASH, range: 750, width: 130, speed: 60, cd: [14, 13, 12], mana: [90, 90, 90], dmg: [70, 110, 150], tip: 'Charges forward, trampling every enemy in the way.' }),
      ab({ name: 'Bloodrage', kind: A.BUFF, cd: [70, 60, 50], mana: [100, 100, 100], dur: [10, 10, 10], buff: { dmg: [40, 70, 100], ms: [6, 8, 10], ls: [15, 15, 15] }, ult: true, tip: 'Rage: bonus damage, speed and lifesteal.' }),
    ],
    build: [4, 14, 11, 10],
    skills: [0, 2, 1],
  },
  {
    name: 'Duskfang', role: 'Assassin', melee: true, blurb: 'Shadow of the night forest. Steps through shadows to finish the weak.',
    hp: 520, hpL: 76, mana: 280, manaL: 26, dmg: 54, dmgL: 5, armor: 3, armorL: 1, range: 170, bat: 30, proj: 0, ms: 20, hpr: 15, mpr: 10,
    look: 'shade',
    abilities: [
      ab({ name: 'Shadow Dagger', kind: A.LINE, hit: SHOT.JUMP, range: 950, width: 55, speed: 85, cd: [12, 11, 10], mana: [80, 85, 90], dmg: [80, 130, 180], magic: false, tip: 'Skill shot: a thrown dagger. Duskfang steps through the shadows to the first enemy it hits.' }),
      ab({ name: 'Venom Blades', kind: A.BUFF, cd: [16, 15, 14], mana: [60, 60, 60], dur: [8, 8, 8], buff: { poison: [20, 35, 50] }, tip: 'Attacks poison the target for 3 seconds.' }),
      ab({ name: 'Smoke Veil', kind: A.BUFF, cd: [18, 17, 16], mana: [70, 70, 70], dur: [4, 4, 4], buff: { evasion: [30, 40, 50], ms: [5, 7, 9] }, tip: 'Evade attacks and move faster.' }),
      ab({ name: 'Execution', kind: A.NUKE, range: 260, cd: [70, 55, 40], mana: [120, 160, 200], dmg: [150, 250, 350], execute: [25, 35, 45], ult: true, tip: 'Deals damage plus a share of the target’s missing health.' }),
    ],
    build: [4, 14, 10, 12],
    skills: [0, 1, 2],
  },
];

// Items. Stats: hp, mana, dmg, armor, as (attack speed %), ms (sub-tiles/tick),
// hpr/mpr (tenths per second), amp (spell damage %), ls (lifesteal %), thorns (% of melee damage returned).
export const ITEMS = [
  { name: 'Short Blade', cost: 350, dmg: 12, icon: 'blade', color: '#c9d1d9', tip: 'A keen little blade.' },
  { name: 'Leather Vest', cost: 300, armor: 4, icon: 'vest', color: '#a8743f', tip: 'Boiled leather, surprisingly tough.' },
  { name: 'Heartstone', cost: 450, hp: 220, icon: 'heart', color: '#ff5d73', tip: 'A warm red stone.' },
  { name: 'Mana Crystal', cost: 400, mana: 220, icon: 'crystal', color: '#5fa8ff', tip: 'Hums with stored magic.' },
  { name: 'Swift Boots', cost: 450, ms: 4, icon: 'boots', color: '#d9a35f', tip: 'Light boots for long lanes.' },
  { name: 'Quick Gloves', cost: 400, as: 20, icon: 'gloves', color: '#ffd166', tip: 'Nimble fingers, faster swings.' },
  { name: 'Moss Ring', cost: 350, hpr: 50, icon: 'ring', color: '#7ed957', tip: 'Living moss mends wounds.' },
  { name: 'Sage Charm', cost: 350, mpr: 30, icon: 'charm', color: '#9b8cff', tip: 'Restores mana over time.' },
  { name: 'Spell Tome', cost: 500, amp: 10, icon: 'tome', color: '#c77dff', tip: 'Ability damage and healing +10%.' },
  { name: 'Vampire Fang', cost: 500, ls: 10, icon: 'fang', color: '#e63946', tip: 'Attacks heal you.' },
  // Recipes: parts are consumed; cost is the extra fee on top of them.
  { name: 'Warblade', cost: 300, parts: [0, 0, 5], dmg: 32, as: 25, icon: 'sword', color: '#e9ecef', tip: 'Twin-forged blade.' },
  { name: 'Thornmail', cost: 350, parts: [1, 2], armor: 9, hp: 260, thorns: 25, icon: 'mail', color: '#6c9a4b', tip: 'Returns 25% of melee damage taken.' },
  { name: 'Windstriders', cost: 250, parts: [4, 5], ms: 6, as: 25, icon: 'wings', color: '#a0e7e5', tip: 'Boots that barely touch the ground.' },
  { name: 'Archmage Staff', cost: 400, parts: [8, 3, 7], amp: 25, mana: 300, mpr: 40, icon: 'staff', color: '#b388ff', tip: 'Ability damage and healing +25%.' },
  { name: 'Bloodthirster', cost: 350, parts: [0, 9], dmg: 25, ls: 18, icon: 'axe', color: '#ff4d6d', tip: 'Drinks deep.' },
  { name: 'Guardian Aegis', cost: 400, parts: [2, 6, 1], hp: 420, armor: 6, hpr: 80, icon: 'shield', color: '#ffd23f', tip: 'The grove’s blessing.' },
];
export const BASIC_ITEMS = ITEMS.map((_, i) => i).filter((i) => !ITEMS[i].parts);
export const RECIPES = ITEMS.map((_, i) => i).filter((i) => ITEMS[i].parts);
/** Full price of an item including its parts. */
export const itemPrice = (i) => ITEMS[i].cost + (ITEMS[i].parts || []).reduce((n, p) => n + itemPrice(p), 0);
export const STAT_NAMES = { hp: 'Health', mana: 'Mana', dmg: 'Damage', armor: 'Armour', as: 'Attack speed %', ms: 'Move speed', hpr: 'Health regen', mpr: 'Mana regen', amp: 'Spell power %', ls: 'Lifesteal %', thorns: 'Thorns %' };

// Lane creeps. gold/xp: bounty. upgrades every 5 minutes add hpUp/dmgUp.
export const CREEPS = [
  { name: 'Sylvan Footman', melee: true, hp: 420, dmg: 19, armor: 2, range: 150, bat: 24, proj: 0, ms: 15, radius: 44, gold: 40, xp: 32, hpUp: 30, dmgUp: 2 },
  { name: 'Sylvan Slinger', melee: false, hp: 290, dmg: 24, armor: 0, range: 560, bat: 28, proj: 50, ms: 15, radius: 40, gold: 50, xp: 42, hpUp: 20, dmgUp: 3 },
];
export const WAVE = [0, 0, 0, 1]; // creep types per lane per wave

// Jungle neutrals.
export const NEUTRALS = [
  { name: 'Broodmother', model: 'spider', big: true, hp: 700, dmg: 34, armor: 3, range: 170, bat: 30, proj: 0, ms: 17, radius: 70, gold: 70, xp: 60 },
  { name: 'Spiderling', model: 'spider', hp: 260, dmg: 16, armor: 1, range: 140, bat: 26, proj: 0, ms: 18, radius: 40, gold: 22, xp: 20 },
  { name: 'Gnome Brute', model: 'gnome', hp: 520, dmg: 30, armor: 4, range: 160, bat: 30, proj: 0, ms: 15, radius: 48, gold: 50, xp: 45 },
  { name: 'Gnome Hexer', model: 'gnome', caster: true, hp: 340, dmg: 26, armor: 1, range: 520, bat: 32, proj: 40, ms: 15, radius: 44, gold: 45, xp: 40 },
  { name: 'Capshroom', model: 'shroom', hp: 380, dmg: 22, armor: 2, range: 150, bat: 28, proj: 0, ms: 14, radius: 46, gold: 34, xp: 30 },
  { name: 'Moss Dragon', model: 'dragon', boss: true, hp: 2600, dmg: 70, armor: 8, range: 420, bat: 40, proj: 36, splash: 220, ms: 14, radius: 120, gold: 120, xp: 200, teamGold: 150 },
];
// Camp kinds: neutral types in each camp.
export const CAMPS = {
  spider: [0, 1, 1],
  gnome: [2, 3, 2],
  shroom: [4, 4, 4],
  dragon: [5],
};
export const CAMP_RESPAWN = 60 * S;
export const LEASH = 7 * T;

// Towers: tier 1 (outermost) .. 5 (base). Core: the objective.
export const TOWER = { hp: [1300, 1550, 1800, 2050, 2300], dmg: [100, 110, 120, 130, 140], armor: 12, range: 900, bat: 20, proj: 70, radius: 120, gold: 160, teamGold: 120 };
export const CORE = { hp: 5000, armor: 15, radius: 200 };
export const FOUNTAIN = { dmg: 260, range: 950, bat: 16, proj: 90 };
