import {
  type Climate,
  CLIMATES,
  DEFAULT_MAP,
  type Landscape,
  type MapOptions,
} from "./climate";
import {
  BUILDING_TIERS,
  BUILDINGS,
  CHURCH,
  CHURCH_POPULATIONS,
  CHURCHES,
  MAP_GENERATOR,
  PARK,
  SHOP_POPULATIONS,
  SHOP_TIERS,
  SHOPS,
  SIGHTS,
  STADIUM,
} from "./constants";
import { layFields } from "./fields";
import { createRng, hashInt, type Rng } from "./rng";
import type { BridgeData, Cargo } from "./types";

export const WATER = 0;
export const GRASS = 1;
export const SAND = 2;

export type IndustryType =
  | "coal_mine"
  | "power_station"
  | "forest"
  | "sawmill"
  | "farm"
  | "factory"
  | "oil_wells"
  | "refinery"
  | "gold_mine"
  | "bank"
  | "copper_mine"
  | "smelter"
  | "water_supply"
  | "water_tower"
  | "plantation"
  | "food_plant"
  | "fishing_camp"
  | "cannery"
  | "ice_quarry"
  | "ice_hotel"
  | "sand_pit"
  | "glassworks"
  | "rubber_plantation"
  | "tyre_factory"
  | "cocoa_farm"
  | "chocolate_factory"
  | "gem_mine"
  | "jeweller";

export const INDUSTRY: Record<
  IndustryType,
  {
    label: string;
    produces?: Cargo;
    // Units produced per second
    rate?: number;
    accepts?: Cargo;
  }
> = {
  coal_mine: { label: "Coal Mine", produces: "coal", rate: 1.1 },
  power_station: { label: "Power Station", accepts: "coal" },
  forest: { label: "Forest", produces: "wood", rate: 0.9 },
  sawmill: { label: "Sawmill", accepts: "wood" },
  farm: { label: "Farm", produces: "grain", rate: 0.8 },
  factory: { label: "Factory", accepts: "grain" },
  oil_wells: { label: "Oil Wells", produces: "oil", rate: 1 },
  refinery: { label: "Oil Refinery", accepts: "oil" },
  gold_mine: { label: "Gold Mine", produces: "gold", rate: 0.5 },
  bank: { label: "Bank", accepts: "gold" },
  copper_mine: { label: "Copper Mine", produces: "copper", rate: 1 },
  smelter: { label: "Smelter", accepts: "copper" },
  water_supply: { label: "Water Supply", produces: "water", rate: 1.2 },
  water_tower: { label: "Water Tower", accepts: "water" },
  plantation: { label: "Fruit Plantation", produces: "fruit", rate: 0.8 },
  food_plant: { label: "Food Plant", accepts: "fruit" },
  fishing_camp: { label: "Fishing Camp", produces: "fish", rate: 0.8 },
  cannery: { label: "Fish Cannery", accepts: "fish" },
  ice_quarry: { label: "Ice Quarry", produces: "ice", rate: 1.1 },
  ice_hotel: { label: "Ice Hotel", accepts: "ice" },
  sand_pit: { label: "Sand Pit", produces: "sand", rate: 1.2 },
  glassworks: { label: "Glassworks", accepts: "sand" },
  rubber_plantation: {
    label: "Rubber Plantation",
    produces: "rubber",
    rate: 0.8,
  },
  tyre_factory: { label: "Tyre Factory", accepts: "rubber" },
  cocoa_farm: { label: "Cocoa Farm", produces: "cocoa", rate: 0.7 },
  chocolate_factory: { label: "Chocolate Factory", accepts: "cocoa" },
  gem_mine: { label: "Emerald Mine", produces: "gems", rate: 0.5 },
  jeweller: { label: "Jeweller", accepts: "gems" },
};

// Industries cover a square of this many tiles
export const INDUSTRY_SIZE = 2;

export type Town = {
  id: number;
  name: string;
  x: number;
  y: number;
  houses: number;
  // How far apart the town's streets are: one runs north-south every
  // `blockX` tiles, and one east-west every `blockY` tiles
  blockX: number;
  blockY: number;
};

// Towns are laid out as a grid of streets around their center, with blocks
// of buildings in between. This tells which streets of that grid can run
// through a tile: buildings only go where none can.
export function streetLines(town: Town, x: number, y: number) {
  return {
    northSouth: (x - town.x) % town.blockX === 0,
    eastWest: (y - town.y) % town.blockY === 0,
  };
}

export type Industry = {
  id: number;
  type: IndustryType;
  name: string;
  // Top corner of its footprint
  x: number;
  y: number;
};

export type House = {
  // Its top corner, for the few buildings that cover more than one tile
  x: number;
  y: number;
  // Index into `BUILDINGS`
  variant: number;
  town: number;
};

// How many people a building adds to the places around it: the ones who
// live or work in it (no two buildings have quite as many), or who visit it
export function peopleIn(house: Pick<House, "x" | "y" | "variant">) {
  const { residents, visitors } = BUILDINGS[house.variant];
  return residents > 0
    ? residents + (hashInt(house.x * 131 + house.y) % (residents >> 1))
    : (visitors ?? 0);
}

// How many people live and work in each town
export function populations(houses: readonly House[], towns: number) {
  const people = Array.from({ length: towns }, () => 0);
  for (const house of houses) {
    if (house.variant < BUILDING_TIERS) {
      people[house.town] += peopleIn(house);
    }
  }
  return people;
}

// A town's church is as big as the town: a chapel in a village, a cathedral
// in a city. So is where its people shop: a corner shop, a row of shops, a
// shopping centre, and the nearer to the center of town the sooner. This
// makes the churches and the shops among these buildings the right ones.
export function fitPlaces(
  houses: House[],
  towns: readonly Pick<Town, "x" | "y">[]
) {
  const people = populations(houses, towns.length);
  const shops: House[][] = towns.map(() => []);
  for (const house of houses) {
    if (CHURCHES.includes(house.variant)) {
      const bigger = CHURCH_POPULATIONS.filter(
        (population) => people[house.town] >= population
      );
      house.variant = CHURCHES[bigger.length];
    } else if (SHOP_TIERS.includes(house.variant)) {
      shops[house.town].push(house);
    }
  }
  shops.forEach((ofTown, town) => {
    const { x, y } = towns[town];
    const far = (shop: House) => Math.hypot(shop.x - x, shop.y - y);
    // Shops that are as far out are taken in the order of the map, which
    // is the same however the buildings were listed
    ofTown
      .sort((a, b) => far(a) - far(b) || a.y - b.y || a.x - b.x)
      .forEach((shop, index) => {
        const bigger = SHOP_POPULATIONS.filter(
          ({ first, each }) => people[town] >= first + each * index
        );
        shop.variant = SHOP_TIERS[bigger.length];
      });
  });
}

// The tiles a building of this kind covers, from its top corner
export function buildingTiles(size: number, tile: number, variant: number) {
  const side = BUILDINGS[variant].size ?? 1;
  const tiles: number[] = [];
  for (let dy = 0; dy < side; dy++) {
    for (let dx = 0; dx < side; dx++) {
      tiles.push(tile + dy * size + dx);
    }
  }
  return tiles;
}

// The part of the game players don't build: terrain, towns, and industries.
// It is never stored in Liveblocks. Every client generates the exact same
// world from the `seed` in Storage, so only what players build has to be
// synced. Towns then grow from there: see `growWorld` in `towns.ts`.
export type World = {
  seed: number;
  // The way of making maps that this one was made with: see `MAP_GENERATOR`
  generator: number;
  size: number;
  climate: Climate;
  landscape: Landscape;
  terrain: Uint8Array;
  // Per-tile random value, used to vary how tiles are drawn
  shade: Uint8Array;
  // Number of trees on each tile
  trees: Uint8Array;
  // What is grown on each tile that is part of a field: see `fields.ts`
  fields: Uint8Array;
  // Streets that belong to towns. Anyone can drive on them.
  townRoads: Uint8Array;
  // Tile → the bridge that a town built there, to take a street over a
  // railway or a canal: see `growWorld`. A map has none to start with.
  townBridges: ReadonlyMap<number, BridgeData>;
  // Index into `houses` / `industries`, or -1
  houseAt: Int16Array;
  industryAt: Int16Array;
  towns: Town[];
  industries: Industry[];
  houses: House[];
};

const TOWN_PREFIXES = [
  "Tun",
  "Bran",
  "Fled",
  "Grin",
  "Sud",
  "War",
  "Pen",
  "Nor",
  "Dar",
  "Hart",
  "Mar",
  "Wren",
  "Car",
  "Ful",
  "Lin",
  "Pad",
  "Gad",
  "Ches",
  "Ket",
  "Brid",
];

const TOWN_SUFFIXES = [
  "ford",
  "bury",
  "ton",
  "wood",
  "ham",
  "stone",
  "well",
  "field",
  "hill",
  "ville",
  "mouth",
  "borough",
  "ley",
  "ingham",
  "bridge",
];

function smooth(t: number) {
  return t * t * (3 - 2 * t);
}

function valueNoise(rng: Rng, size: number, cell: number): Float32Array {
  const n = Math.ceil(size / cell) + 2;
  const lattice = new Float32Array(n * n);
  for (let i = 0; i < lattice.length; i++) {
    lattice[i] = rng();
  }

  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const gx = x / cell;
      const gy = y / cell;
      const x0 = Math.floor(gx);
      const y0 = Math.floor(gy);
      const tx = smooth(gx - x0);
      const ty = smooth(gy - y0);
      const a = lattice[y0 * n + x0];
      const b = lattice[y0 * n + x0 + 1];
      const c = lattice[(y0 + 1) * n + x0];
      const d = lattice[(y0 + 1) * n + x0 + 1];
      out[y * size + x] =
        (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty;
    }
  }
  return out;
}

export function tileX(world: { size: number }, tile: number) {
  return tile % world.size;
}

export function tileY(world: { size: number }, tile: number) {
  return Math.floor(tile / world.size);
}

export function isBlocked(world: World, tile: number) {
  return world.houseAt[tile] >= 0 || world.industryAt[tile] >= 0;
}

export function nearestTown(world: World, x: number, y: number): Town | null {
  return world.towns.length > 0 ? nearestTownOf(world.towns, x, y) : null;
}

// How many towns a map of this size has, if there is room for all of them
export function townsOn(size: number, landscape: Landscape) {
  const scale = (size * size) / (64 * 64);
  return Math.round(7 * scale * (landscape === "island" ? ISLAND_LAND : 1));
}

// How far inland a tile of an island map is: 0 out at sea, 1 where the land
// is as high as it would be on the mainland
function inland(x: number, y: number, size: number) {
  const center = (size - 1) / 2;
  const dx = Math.abs(x - center) / center;
  const dy = Math.abs(y - center) / center;
  // Halfway between a square and a circle, so the coast follows the edges
  // of the map and cuts off its corners
  const out = (Math.max(dx, dy) + Math.hypot(dx, dy)) / 2;
  return smooth(Math.max(0, Math.min(1, (1 - out) / ISLAND_COAST)));
}

// How much of the way from the edge of an island map to its center it takes
// for the land to come up out of the sea
const ISLAND_COAST = 0.2;
// How much less land an island map has than a mainland one
const ISLAND_LAND = 0.7;
// How big the biggest towns start out: see `townSizes` in `generateWorld`
const BIGGEST_START = 0.55;

// Bigger maps have the same kind of landscape, and more of everything on
// it. `size` is the length of a side, in tiles.
//
// What players build is stored by tile, on top of a map that isn't stored.
// So the same seed has to give the same map for as long as a room is played
// in: a change to how maps are made would move an industry onto someone's
// railway. `generator` is the way of making maps that a room's map was made
// with (see `MAP_GENERATOR`), and anything that changes the map goes by it.
export function generateWorld(
  seed: number,
  size: number,
  { climate, landscape }: MapOptions = DEFAULT_MAP,
  generator = MAP_GENERATOR
): World {
  const count = size * size;
  // Towns used to start out wide and low: long streets of cottages around
  // a few bigger buildings, with thousands of people in the biggest. Now
  // they are smaller and more built up, with the cottages in a ring around
  // the rest: few start with more than a thousand people.
  const compact = generator >= 2;
  const island = landscape === "island";
  const country = CLIMATES[climate];
  // How many times bigger than the smallest map this one is, counting land
  const scale = (count / (64 * 64)) * (island ? ISLAND_LAND : 1);
  const rng = createRng(seed);

  const terrain = new Uint8Array(count);
  const shade = new Uint8Array(count);
  const trees = new Uint8Array(count);
  const townRoads = new Uint8Array(count);
  const houseAt = new Int16Array(count).fill(-1);
  const industryAt = new Int16Array(count).fill(-1);
  const towns: Town[] = [];
  const industries: Industry[] = [];
  const houses: House[] = [];

  const inBounds = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < size && y < size;

  // Terrain. The lowest part of the height map becomes water: a fifth of
  // it, in most climates.
  const large = valueNoise(rng, size, 18);
  const medium = valueNoise(rng, size, 8);
  const small = valueNoise(rng, size, 4);
  const height = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    height[i] = 0.55 * large[i] + 0.3 * medium[i] + 0.15 * small[i];
    shade[i] = Math.floor(rng() * 256);
  }
  const waterLevel =
    Float32Array.from(height).sort()[Math.floor(count * country.water)];
  if (island) {
    // The land slopes down into the sea toward the edges of the map
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const shore = inland(x, y, size);
        const edge = Math.min(x, y, size - 1 - x, size - 1 - y);
        height[y * size + x] =
          edge < 3 ? -1 : height[y * size + x] - (1 - shore) * 0.6;
      }
    }
  }
  for (let i = 0; i < count; i++) {
    terrain[i] = height[i] < waterLevel ? WATER : GRASS;
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      if (terrain[i] === WATER) {
        continue;
      }
      const nearWater =
        (inBounds(x + 1, y) && terrain[i + 1] === WATER) ||
        (inBounds(x - 1, y) && terrain[i - 1] === WATER) ||
        (inBounds(x, y + 1) && terrain[i + size] === WATER) ||
        (inBounds(x, y - 1) && terrain[i - size] === WATER);
      if (nearWater) {
        terrain[i] = SAND;
      }
    }
  }

  // Woodland
  const woodland = valueNoise(rng, size, 7);
  for (let i = 0; i < count; i++) {
    if (terrain[i] !== GRASS) {
      continue;
    }
    if (woodland[i] > country.woodland) {
      trees[i] = 1 + Math.floor(rng() * 3);
    } else if (rng() < country.strayTrees) {
      trees[i] = 1;
    }
  }

  // Towns
  const usedNames = new Set<string>();
  const townStreets: number[][] = [];
  // How big each town starts out, from 0 (a hamlet: a crossroads with a
  // few cottages) to 1 (a town with offices and several streets). No town
  // starts out bigger than `BIGGEST_START` now: the rest is for it to grow
  // into.
  const townSizes: number[] = [];
  const townCount = townsOn(size, landscape);
  for (
    let attempt = 0;
    attempt < 800 * scale && towns.length < townCount;
    attempt++
  ) {
    const x = 7 + Math.floor(rng() * (size - 14));
    const y = 7 + Math.floor(rng() * (size - 14));
    if (terrain[y * size + x] === WATER) {
      continue;
    }
    if (towns.some((town) => Math.hypot(town.x - x, town.y - y) < 14)) {
      continue;
    }
    let land = 0;
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        if (terrain[(y + dy) * size + x + dx] !== WATER) {
          land++;
        }
      }
    }
    if (land < 73) {
      continue;
    }

    let name = "";
    do {
      name =
        TOWN_PREFIXES[Math.floor(rng() * TOWN_PREFIXES.length)] +
        TOWN_SUFFIXES[Math.floor(rng() * TOWN_SUFFIXES.length)];
    } while (usedNames.has(name));
    usedNames.add(name);

    const streets: number[] = [];
    const layStreet = (
      fromX: number,
      fromY: number,
      dx: number,
      dy: number,
      length: number
    ) => {
      for (let step = 0; step <= length; step++) {
        const sx = fromX + dx * step;
        const sy = fromY + dy * step;
        if (!inBounds(sx, sy) || terrain[sy * size + sx] === WATER) {
          return;
        }
        const tile = sy * size + sx;
        // Never right next to a street of another town that runs the same
        // way: that would look like one street, twice as wide
        const beside = (side: number) => {
          const bx = sx + dy * side;
          const by = sy + dx * side;
          return inBounds(bx, by) && townRoads[by * size + bx] === 1;
        };
        if (step > 0 && !townRoads[tile] && (beside(-1) || beside(1))) {
          return;
        }
        if (!townRoads[tile]) {
          townRoads[tile] = 1;
          streets.push(tile);
        }
      }
    };

    // Blocks are two buildings deep, so every building is on a street, and
    // a few buildings long. Which way they lie differs per town.
    const long = 4 + Math.floor(rng() * 3);
    const sideStreetsAlongX = rng() < 0.5;
    const townSize = compact ? rng() * BIGGEST_START : rng();

    // Two main streets cross in the center: one tile long in each
    // direction for the smallest hamlet, up to five for the biggest town
    // (eight, the way maps used to be made)
    const arm = () =>
      1 + Math.round(townSize * (compact ? 4 : 5)) + Math.floor(rng() * 3);
    layStreet(x, y, 1, 0, arm());
    layStreet(x, y, -1, 0, arm());
    layStreet(x, y, 0, 1, arm());
    layStreet(x, y, 0, -1, arm());
    // Bigger towns also start with side streets, a block or two away
    for (const blocks of [1, 2]) {
      for (const side of [-1, 1]) {
        if (rng() > townSize * 1.4 - (blocks - 1) * 0.5) {
          continue;
        }
        const [dx, dy] = sideStreetsAlongX ? [1, 0] : [0, 1];
        const cornerX = x + dy * side * 3 * blocks;
        const cornerY = y + dx * side * 3 * blocks;
        if (inBounds(cornerX, cornerY) && townRoads[cornerY * size + cornerX]) {
          const reach = () =>
            1 +
            Math.floor(rng() * (2 + townSize * (compact ? 3 : 4))) -
            (blocks - 1);
          layStreet(cornerX, cornerY, dx, dy, reach());
          layStreet(cornerX, cornerY, -dx, -dy, reach());
        }
      }
    }

    towns.push({
      id: towns.length,
      name,
      x,
      y,
      houses: 0,
      blockX: sideStreetsAlongX ? long : 3,
      blockY: sideStreetsAlongX ? 3 : long,
    });
    townStreets.push(streets);
    townSizes.push(townSize);
  }

  // Some of the bigger towns have a stadium from the start, at the edge of
  // town. The others get one when they have grown for a while.
  for (const town of towns) {
    if (rng() > 0.6 || townSizes[town.id] < 0.45) {
      continue;
    }
    const sites: number[] = [];
    for (let dy = -5; dy <= 4; dy++) {
      for (let dx = -5; dx <= 4; dx++) {
        const corner = (town.y + dy) * size + town.x + dx;
        const tiles = buildingTiles(size, corner, STADIUM);
        const fits = tiles.every((tile) => {
          const lines = streetLines(town, tile % size, Math.floor(tile / size));
          return (
            terrain[tile] !== WATER &&
            houseAt[tile] < 0 &&
            !lines.northSouth &&
            !lines.eastWest
          );
        });
        const onStreet = tiles.some(
          (tile) =>
            townRoads[tile - 1] ||
            townRoads[tile + 1] ||
            townRoads[tile - size] ||
            townRoads[tile + size]
        );
        const central = dx >= -2 && dx <= 1 && dy >= -2 && dy <= 1;
        if (fits && onStreet && !central) {
          sites.push(corner);
        }
      }
    }
    if (sites.length > 0) {
      const corner = sites[Math.floor(rng() * sites.length)];
      for (const tile of buildingTiles(size, corner, STADIUM)) {
        houseAt[tile] = houses.length;
      }
      houses.push({
        x: corner % size,
        y: Math.floor(corner / size),
        variant: STADIUM,
        town: town.id,
      });
      town.houses++;
    }
  }

  // Houses line the streets, and get taller toward the town center. They
  // keep off the tiles where the town's streets will run as it grows.
  // (The sights have their own dice, so that the rest of the map is the
  // same as it was before there were any.)
  const sights = createRng(hashInt(seed * 53 + 977));
  towns.forEach((town, townIndex) => {
    const first = houses.length;
    const townSize = townSizes[townIndex];
    for (const street of townStreets[townIndex]) {
      const sx = street % size;
      const sy = Math.floor(street / size);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const hx = sx + dx;
          const hy = sy + dy;
          if ((dx === 0 && dy === 0) || !inBounds(hx, hy)) {
            continue;
          }
          const tile = hy * size + hx;
          const lines = streetLines(town, hx, hy);
          // Where two towns meet, a house can be on the land of the other
          // town: it keeps off the streets of that one too
          const theirs = streetLines(nearestTownOf(towns, hx, hy), hx, hy);
          if (
            terrain[tile] === WATER ||
            houseAt[tile] >= 0 ||
            townRoads[tile] === 1 ||
            lines.northSouth ||
            lines.eastWest ||
            theirs.northSouth ||
            theirs.eastWest
          ) {
            continue;
          }
          // Small towns are sparser, and only have houses. Bigger ones are
          // built up, with offices in the center.
          const chance = (dx === 0 || dy === 0 ? 0.55 : 0.2) + 0.35 * townSize;
          if (rng() > chance) {
            continue;
          }
          const distance = Math.hypot(hx - town.x, hy - town.y);
          const height = compact
            ? 0.9 + 2.4 * townSize - 0.4 * distance + rng()
            : 0.4 + 2.6 * townSize - 0.55 * distance + rng();
          const variant = Math.max(0, Math.min(3, Math.floor(height)));
          houseAt[tile] = houses.length;
          houses.push({ x: hx, y: hy, variant, town: town.id });
          town.houses++;
        }
      }
    }

    // A few of them are not houses: every town has a church near its
    // center, all but the smallest have shops, and most have a park
    const places = [CHURCH];
    if (townSize > 0.2) {
      places.push(SHOPS);
    }
    if (rng() < townSize) {
      places.push(SHOPS);
    }
    if (rng() < 0.2 + 0.6 * townSize) {
      places.push(PARK);
    }
    for (const variant of places) {
      const reach = variant === PARK ? 4 : 2;
      const choices = houses
        .slice(first)
        .filter(
          (house) =>
            house.variant <= 3 &&
            Math.max(Math.abs(house.x - town.x), Math.abs(house.y - town.y)) <=
              reach
        );
      if (choices.length > 0) {
        choices[Math.floor(rng() * choices.length)].variant = variant;
      }
    }
    // And a town here and there has something to see, in the place of one
    // of its small houses. The other towns may get one as they grow.
    if (sights() < 0.1 + (compact ? 0.45 : 0.25) * townSize) {
      const choices = houses
        .slice(first)
        .filter(
          (house) =>
            house.variant <= 1 &&
            Math.max(Math.abs(house.x - town.x), Math.abs(house.y - town.y)) <=
              4
        );
      const sight = SIGHTS[Math.floor(sights() * SIGHTS.length)];
      if (choices.length > 0) {
        choices[Math.floor(sights() * choices.length)].variant = sight;
      }
    }
  });
  fitPlaces(houses, towns);

  // Industries
  const canPlaceIndustry = (x: number, y: number) => {
    for (let dy = -2; dy < INDUSTRY_SIZE + 2; dy++) {
      for (let dx = -2; dx < INDUSTRY_SIZE + 2; dx++) {
        const px = x + dx;
        const py = y + dy;
        if (!inBounds(px, py)) {
          return false;
        }
        const tile = py * size + px;
        if (townRoads[tile] || houseAt[tile] >= 0) {
          return false;
        }
        const inFootprint =
          dx >= 0 && dy >= 0 && dx < INDUSTRY_SIZE && dy < INDUSTRY_SIZE;
        if (inFootprint && terrain[tile] === WATER) {
          return false;
        }
      }
    }
    return industries.every(
      (other) => Math.max(Math.abs(other.x - x), Math.abs(other.y - y)) >= 7
    );
  };

  // Every round of the plan adds one more set of industries. Consumers come
  // first, so producers can be placed far away from them.
  const rounds = Math.max(1, Math.round(scale));
  const plan = [country.consumers, country.producers].flatMap((types) =>
    Array.from({ length: rounds }, () => types).flat()
  );
  for (const type of plan) {
    const produces = INDUSTRY[type].produces;
    const consumers = industries.filter(
      (other) => produces && INDUSTRY[other.type].accepts === produces
    );

    for (let attempt = 0; attempt < 1200; attempt++) {
      const x = 3 + Math.floor(rng() * (size - 8));
      const y = 3 + Math.floor(rng() * (size - 8));
      if (!canPlaceIndustry(x, y)) {
        continue;
      }
      // Keep producers a decent trip away from whoever buys their cargo.
      // Relax the rule if the map is too cramped to satisfy it.
      const minDistance = attempt < 800 ? 16 : 8;
      if (
        consumers.some(
          (other) => Math.abs(other.x - x) + Math.abs(other.y - y) < minDistance
        )
      ) {
        continue;
      }

      const id = industries.length;
      const town = towns.length > 0 ? nearestTownOf(towns, x, y) : null;
      industries.push({
        id,
        type,
        name: `${town ? `${town.name} ` : ""}${INDUSTRY[type].label}`,
        x,
        y,
      });
      for (let dy = 0; dy < INDUSTRY_SIZE; dy++) {
        for (let dx = 0; dx < INDUSTRY_SIZE; dx++) {
          industryAt[(y + dy) * size + x + dx] = id;
        }
      }
      break;
    }
  }

  // Nothing grows on streets or under buildings
  for (let i = 0; i < count; i++) {
    if (townRoads[i] || houseAt[i] >= 0 || industryAt[i] >= 0) {
      trees[i] = 0;
    }
  }

  // Farmland, which keeps a little away from the towns as they are now.
  // They grow over it.
  const town = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    if (townRoads[i] || houseAt[i] >= 0) {
      const x = i % size;
      const y = Math.floor(i / size);
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          if (inBounds(x + dx, y + dy)) {
            town[i + dy * size + dx] = 1;
          }
        }
      }
    }
  }
  const wet = (x: number, y: number) =>
    inBounds(x, y) && terrain[y * size + x] === WATER;
  const fields = layFields({
    seed,
    size,
    climate,
    scale,
    farms: industries
      .filter((industry) => country.farms.includes(industry.type))
      .map(({ x, y }) => ({ x: x + 1, y: y + 1 })),
    open: (tile) =>
      terrain[tile] === GRASS && !town[tile] && industryAt[tile] < 0,
    site: (x, y) => {
      const tile = y * size + x;
      const watered =
        !country.dry ||
        [-3, -2, -1, 0, 1, 2, 3].some((d) => wet(x + d, y) || wet(x, y + d));
      return (
        terrain[tile] === GRASS && trees[tile] === 0 && !town[tile] && watered
      );
    },
  });
  for (let i = 0; i < count; i++) {
    if (fields[i]) {
      trees[i] = 0;
    }
  }

  return {
    seed,
    generator,
    size,
    climate,
    landscape,
    terrain,
    shade,
    trees,
    fields,
    townRoads,
    townBridges: new Map(),
    houseAt,
    industryAt,
    towns,
    industries,
    houses,
  };
}

function nearestTownOf(towns: Town[], x: number, y: number): Town {
  let best = towns[0];
  for (const town of towns) {
    if (
      Math.hypot(town.x - x, town.y - y) < Math.hypot(best.x - x, best.y - y)
    ) {
      best = town;
    }
  }
  return best;
}
