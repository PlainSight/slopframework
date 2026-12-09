// Ironvale unit and building tables. Shared by the sim, the client UI and the CPU.
// Units of measure: 1 tile = 256 sub-units ("T"), 20 sim ticks per second.

export const T = 256;
export const TICK_RATE = 20;
export const TICKS_PER_TURN = 2; // 10 lockstep turns per second
export const SUPPLY_CAP = 100;

export const RACES = [
  { name: 'Forge', blurb: 'Armoured machines. Riggers stay to build structures.', color: '#e8a33d' },
  { name: 'Bloom', blurb: 'Living swarm. Regenerates. Grubs become their structures.', color: '#7ed957' },
];

/** Player colours by slot. */
export const SLOT_COLORS = ['#4aa3ff', '#ff5a4f', '#ffd23f', '#b06cff'];

// Unit roles.
export const WORKER = 0, BASIC = 1, RAIDER = 2, SIEGE = 3, FLYER = 4;

/**
 * speed: sub/tick; radius: sub; sight: tiles; range: sub (edge to edge);
 * cd: ticks between attacks; splash: sub radius; time: ticks to train.
 * Basic-unit mirror fights (Trooper v Trooper, Biter v Biter) take ~12 s.
 */
export const UNITS = [
  // Forge
  { name: 'Rigger', race: 0, role: WORKER, key: 'R', hp: 40, armor: 0, speed: 36, radius: 80, sight: 7, range: 24, dmg: 4, cd: 30, air: false, hitsAir: false, hitsGround: true, splash: 0, ore: 50, flux: 0, supply: 1, time: 240, from: 0,
    desc: 'Gathers ore and flux. Builds Forge structures and stays until they are done.' },
  { name: 'Trooper', race: 0, role: BASIC, key: 'T', hp: 60, armor: 1, speed: 29, radius: 80, sight: 8, range: 1024, dmg: 7, cd: 26, air: false, hitsAir: true, hitsGround: true, splash: 0, ore: 50, flux: 0, supply: 1, time: 270, from: 3,
    desc: 'Rifle infantry. Shoots ground and air.' },
  { name: 'Outrider', race: 0, role: RAIDER, key: 'O', hp: 80, armor: 0, speed: 51, radius: 100, sight: 9, range: 40, dmg: 9, cd: 20, air: false, hitsAir: false, hitsGround: true, splash: 0, ore: 75, flux: 25, supply: 2, time: 360, from: 3,
    desc: 'Fast bike with a shock lance. Great for raiding workers.' },
  { name: 'Mortar', race: 0, role: SIEGE, key: 'M', hp: 100, armor: 1, speed: 24, radius: 110, sight: 9, range: 1792, dmg: 22, cd: 60, air: false, hitsAir: false, hitsGround: true, splash: 300, ore: 125, flux: 75, supply: 3, time: 600, from: 4,
    desc: 'Slow artillery. Long range splash damage against ground.' },
  { name: 'Hawk', race: 0, role: FLYER, key: 'H', hp: 120, armor: 1, speed: 42, radius: 120, sight: 9, range: 1024, dmg: 10, cd: 30, air: true, hitsAir: true, hitsGround: true, splash: 0, ore: 150, flux: 100, supply: 3, time: 640, from: 4,
    desc: 'Gunship. Flies over terrain, hits ground and air.' },
  // Bloom
  { name: 'Grub', race: 1, role: WORKER, key: 'G', hp: 40, armor: 0, speed: 36, radius: 80, sight: 7, range: 24, dmg: 4, cd: 30, air: false, hitsAir: false, hitsGround: true, splash: 0, ore: 50, flux: 0, supply: 1, time: 200, from: 5,
    desc: 'Gathers ore and flux. Morphs into Bloom structures (the Grub is used up).' },
  { name: 'Biter', race: 1, role: BASIC, key: 'B', hp: 80, armor: 0, speed: 40, radius: 80, sight: 7, range: 24, dmg: 8, cd: 26, air: false, hitsAir: false, hitsGround: true, splash: 0, ore: 50, flux: 0, supply: 1, time: 260, from: 8,
    desc: 'Quick, cheap melee swarmer. Ground only.' },
  { name: 'Spitter', race: 1, role: RAIDER, key: 'S', hp: 70, armor: 0, speed: 31, radius: 85, sight: 8, range: 1280, dmg: 9, cd: 28, air: false, hitsAir: true, hitsGround: true, splash: 0, ore: 50, flux: 25, supply: 1, time: 320, from: 8,
    desc: 'Ranged acid spitter. Hits ground and air.' },
  { name: 'Brute', race: 1, role: SIEGE, key: 'U', hp: 220, armor: 2, speed: 28, radius: 130, sight: 7, range: 32, dmg: 18, cd: 30, air: false, hitsAir: false, hitsGround: true, splash: 0, ore: 125, flux: 50, supply: 3, time: 600, from: 9,
    desc: 'Armoured bruiser that soaks damage and wrecks buildings.' },
  { name: 'Gloom', race: 1, role: FLYER, key: 'L', hp: 130, armor: 1, speed: 36, radius: 120, sight: 9, range: 128, dmg: 14, cd: 40, air: true, hitsAir: false, hitsGround: true, splash: 200, ore: 125, flux: 100, supply: 3, time: 640, from: 9,
    desc: 'Floating bomber. Drops splash acid on ground targets only.' },
];

// Building roles.
export const B_MAIN = 0, B_SUPPLY = 1, B_EXTRACT = 2, B_PROD = 3, B_TECH = 4;

/** w,h: tiles; time: ticks to build; supply: provided; trains: unit indices; req: building index needed. */
export const BLDS = [
  // Forge
  { name: 'Command Hall', race: 0, role: B_MAIN, key: 'C', w: 4, h: 4, hp: 1500, armor: 1, ore: 400, flux: 0, time: 1200, supply: 10, drop: true, trains: [0], req: -1, sight: 10,
    gun: { range: 1536, dmg: 8, cd: 30 },
    desc: 'Main base. Trains Riggers; ore and flux are delivered here. A mounted gun covers the base against ground units.' },
  { name: 'Supply Depot', race: 0, role: B_SUPPLY, key: 'S', w: 2, h: 2, hp: 400, armor: 1, ore: 100, flux: 0, time: 400, supply: 8, drop: false, trains: [], req: -1, sight: 6,
    desc: '+8 supply.' },
  { name: 'Refinery', race: 0, role: B_EXTRACT, key: 'R', w: 3, h: 3, hp: 500, armor: 1, ore: 75, flux: 0, time: 400, supply: 0, drop: false, trains: [], req: -1, sight: 6,
    desc: 'Built on a flux vent so workers can harvest flux.' },
  { name: 'Barracks', race: 0, role: B_PROD, key: 'B', w: 3, h: 3, hp: 900, armor: 1, ore: 150, flux: 0, time: 700, supply: 0, drop: false, trains: [1, 2], req: -1, sight: 7,
    desc: 'Trains Troopers and Outriders.' },
  { name: 'Foundry', race: 0, role: B_TECH, key: 'F', w: 3, h: 3, hp: 1000, armor: 1, ore: 150, flux: 100, time: 800, supply: 0, drop: false, trains: [3, 4], req: 3, sight: 7,
    desc: 'Builds Mortars and Hawks. Needs a Barracks.' },
  // Bloom
  { name: 'Hive', race: 1, role: B_MAIN, key: 'C', w: 4, h: 4, hp: 1400, armor: 1, ore: 300, flux: 0, time: 1200, supply: 10, drop: true, trains: [5], req: -1, sight: 10,
    desc: 'Main base. Spawns Grubs; ore and flux are delivered here.' },
  { name: 'Spore Pod', race: 1, role: B_SUPPLY, key: 'S', w: 2, h: 2, hp: 350, armor: 0, ore: 75, flux: 0, time: 400, supply: 8, drop: false, trains: [], req: -1, sight: 6,
    desc: '+8 supply.' },
  { name: 'Siphon', race: 1, role: B_EXTRACT, key: 'R', w: 3, h: 3, hp: 450, armor: 0, ore: 50, flux: 0, time: 400, supply: 0, drop: false, trains: [], req: -1, sight: 6,
    desc: 'Grows over a flux vent so workers can harvest flux.' },
  { name: 'Nest', race: 1, role: B_PROD, key: 'B', w: 3, h: 3, hp: 850, armor: 0, ore: 125, flux: 0, time: 700, supply: 0, drop: false, trains: [6, 7], req: -1, sight: 7,
    desc: 'Spawns Biters and Spitters.' },
  { name: 'Den', race: 1, role: B_TECH, key: 'F', w: 3, h: 3, hp: 950, armor: 0, ore: 125, flux: 100, time: 800, supply: 0, drop: false, trains: [8, 9], req: 8, sight: 7,
    desc: 'Spawns Brutes and Glooms. Needs a Nest.' },
];

/** Buildable structures (indices into BLDS) for a race, in command-card order. */
export const buildList = (race) => BLDS.map((b, i) => i).filter((i) => BLDS[i].race === race);
/** The main building index for a race. */
export const mainOf = (race) => (race === 0 ? 0 : 5);
/** The worker unit index for a race. */
export const workerOf = (race) => (race === 0 ? 0 : 5);

// Resources.
export const ORE_PER_NODE = 1500, ORE_PER_TRIP = 5, ORE_MINE_TICKS = 40;
export const FLUX_PER_VENT = 2500, FLUX_PER_TRIP = 4, FLUX_MINE_TICKS = 30;
export const START_ORE = 50, START_WORKERS = 5;
/** Bloom regeneration: 1 hp every this many ticks. */
export const REGEN_TICKS = 40;
