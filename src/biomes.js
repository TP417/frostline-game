// Biomes: what a stretch of course looks like (prop sets, clusters, overhead spans).
// Sections pick a biome; each mountain keeps its own palette and sky across biomes.
//
// fill:     natural props scattered on the outer terrain [kind, weight]
// density:  fill density multiplier
// clusters: "lived-in" groupings placed off the line (see CLUSTERS)
// every:    metres between clusters [min, max]
// edge:     small items right at the channel edge (signs, lamps)
// spans:    chance per 100 m of an overhead structure crossing the course
export const BIOMES = {
  forest: {
    fill: [['pine', 1], ['pineTall', 0.7], ['boulder', 0.12], ['shrub', 0.2]],
    density: 1,
    clusters: ['cabinYard', 'parked', 'tower', 'cabinYard', 'mast'],
    every: [120, 180],
    edge: ['sign'],
    spans: { gondola: 0.14, lights: 0.1 },
  },
  village: {
    fill: [['pine', 1], ['shrub', 0.6], ['pineTall', 0.3]],
    density: 0.45,
    clusters: ['cabinYard', 'lodgeYard', 'parked', 'cabinYard', 'tower', 'cabinPair'],
    every: [40, 70],
    edge: ['lampPost', 'sign'],
    spans: { lights: 0.6 },
  },
  desert: {
    fill: [['cactus', 1], ['roundTree', 0.55], ['shrub', 0.5], ['boulder', 0.35]],
    density: 0.5,
    clusters: ['stacks', 'parked', 'tower', 'stacks', 'cabinYard'],
    every: [70, 120],
    edge: ['sign'],
    spans: { lights: 0.25 },
  },
  crystal: {
    fill: [['crystal', 0.5], ['pineTall', 0.6], ['boulder', 0.6]],
    density: 0.55,
    clusters: ['crystalField', 'parked', 'mast', 'crystalField', 'cabinYard'],
    every: [80, 130],
    edge: ['sign'],
    spans: { gondola: 0.14, lights: 0.12 },
  },
  neon: {
    fill: [['pineTall', 0.5], ['boulder', 0.25]],
    density: 0.35,
    clusters: ['hover', 'mast', 'hover', 'lodgeYard'],
    every: [60, 100],
    edge: ['lampPost', 'sign'],
    spans: { arch: 0.4, lights: 0.25 },
  },
  volcanic: {
    fill: [['deadTree', 0.7], ['boulder', 1], ['vent', 0.18]],
    density: 0.55,
    clusters: ['ventField', 'mast', 'parked', 'stacks'],
    every: [70, 120],
    edge: ['sign'],
    spans: { gondola: 0.12, lights: 0.15 },
  },
  lunar: {
    fill: [['boulder', 1], ['crystal', 0.12]],
    density: 0.4,
    clusters: ['base', 'dishes', 'hover', 'base'],
    every: [80, 130],
    edge: ['lampPost'],
    spans: { arch: 0.3 },
  },
  canyon: {
    fill: [['boulder', 1]],
    density: 0.25,
    clusters: [],
    every: [999, 999],
    edge: [],
    spans: {},
  },
  tunnel: { fill: [], density: 0, clusters: [], every: [999, 999], edge: [], spans: {} },
};

// Cluster templates: [kind, ds (along), dd (outward from anchor), rot (0 = faces course)].
// 'VEH' is replaced by the mountain's vehicle kind(s).
export const CLUSTERS = {
  cabinYard: [['cabin', 0, 0, 0], ['VEH', 7.5, -2.5, 'park'], ['sign1', -6, -5, 0]],
  cabinPair: [['cabin', -5, 2, 0.15], ['cabin', 6, 4, -0.2], ['lampPost', 0, -4, 0]],
  lodgeYard: [['lodge', 0, 4, 0], ['VEH', -12, -2, 'park'], ['lampPost', 9, -3, 0], ['lampPost', -6, -3, 0]],
  parked: [['VEH', 0, 0, 'park'], ['VEH', 4.5, 0.6, 'park'], ['sign0', -6, -1.5, 0]],
  tower: [['waterTower', 0, 2, 0], ['shrub', 4, -1, 0]],
  mast: [['mast', 0, 4, 0]],
  stacks: [['rockStack', 0, 6, 0], ['rockStack', 9, 16, 0.5], ['rockStack', -8, 24, 1]],
  crystalField: [['crystal', 0, 0, 0], ['crystal', 4, 3, 1], ['crystal', -3, 6, 2], ['crystal', 7, 9, 0.5]],
  ventField: [['vent', 0, 4, 0], ['vent', 10, 12, 0], ['boulder', -5, 2, 0]],
  base: [['dome', 0, 7, 0], ['dish', 11, 3, 0.4], ['hoverTruck', -9, -1, 'park']],
  dishes: [['dish', 0, 2, 0.3], ['dish', 9, 7, -0.4]],
  hover: [['hoverTruck', 0, 0, 'park'], ['hoverTruck', 6, 1.5, 'park'], ['lampPost', -5, -2, 0]],
};

// Footprint radius (m) of each kind: used to keep things apart and off the line.
export const FOOTPRINT = {
  pine: 1.8, pineTall: 1.4, tree: 1.8, roundTree: 2.4, deadTree: 1, cactus: 1, shrub: 0.9, boulder: 1.2,
  rockStack: 2, crystal: 1.4, vent: 2.6, cabin: 4.2, lodge: 8.5, waterTower: 3, mast: 1.6, lampPost: 0.8,
  sign0: 1.5, sign1: 1.5, sign2: 1.5, sign3: 1.5, truck: 3, truck2: 3, snowcat: 3.4, hoverTruck: 3.6, dome: 5.5, dish: 3,
};

