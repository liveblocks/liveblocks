import { type Climate, CLIMATES } from "./climate";
import { createRng, hashInt } from "./rng";

// Farmland: plots of crops in rows, side by side like a quilt. It is only
// there to look at. Anything can be built on a field, at no extra cost.

// How many crops a climate has: see `crops` in `render/looks.ts`
export const CROPS = 4;

// A tile of a field holds one more than its crop, and `CROPS` more than
// that when its rows run from north to south. Zero is a tile without one.
export function cropOf(field: number) {
  return (field - 1) % CROPS;
}

export function rowsNorthSouth(field: number) {
  return field > CROPS;
}

// Set to true when the crop row artwork is ready to ship again.
const FARMLAND_ENABLED = false;

// The share of the plots of a farm that are left as they were
const FALLOW = 0.2;
// Farms that aren't around an industry are at least this far apart
const FARM_GAP = 12;

type Land = {
  seed: number;
  size: number;
  climate: Climate;
  // How many times bigger than the smallest map this one is, counting land
  scale: number;
  // The middle of every industry that has fields around it
  farms: readonly { x: number; y: number }[];
  // Whether a tile can be part of a field
  open: (tile: number) => boolean;
  // Whether a farm can be around a tile, where there is no industry
  site: (x: number, y: number) => boolean;
};

export function layFields({
  seed,
  size,
  climate,
  scale,
  farms,
  open,
  site,
}: Land) {
  const fields = new Uint8Array(size * size);
  if (!FARMLAND_ENABLED) {
    return fields;
  }
  // Fields have their own dice, so that the rest of the map is the same as
  // it was before there were any
  const rng = createRng(hashInt(seed * 71 + 389));
  const middles: { x: number; y: number }[] = [];

  // The fields of one farm: strips of plots of a few tiles each, out to
  // about `reach` tiles from its middle
  const farm = (cx: number, cy: number, reach: number) => {
    middles.push({ x: cx, y: cy });
    const turned = rng() < 0.5;
    let crop = Math.floor(rng() * CROPS);
    let a = -reach - Math.floor(rng() * 2);
    while (a <= reach) {
      const wide = 2;
      let b = -reach - Math.floor(rng() * 2);
      while (b <= reach) {
        const long = 2;
        // Never the same crop as the plot before it in the strip
        crop = (crop + 1 + Math.floor(rng() * (CROPS - 1))) % CROPS;
        const field = 1 + crop + (rng() < 0.5 ? CROPS : 0);
        const far = Math.hypot(a + wide / 2, b + long / 2);
        const fallow = rng() < FALLOW;
        // The edge of the farm is ragged
        if (!fallow && far <= reach * (0.62 + rng() * 0.38)) {
          const tiles: number[] = [];
          for (let i = 0; i < wide; i++) {
            for (let j = 0; j < long; j++) {
              const x = cx + (turned ? b + j : a + i);
              const y = cy + (turned ? a + i : b + j);
              const tile = y * size + x;
              if (
                x >= 0 &&
                y >= 0 &&
                x < size &&
                y < size &&
                fields[tile] === 0 &&
                open(tile)
              ) {
                tiles.push(tile);
              }
            }
          }
          // A plot that mostly doesn't fit is left out
          if (tiles.length >= Math.max(2, (wide * long) / 2)) {
            for (const tile of tiles) {
              fields[tile] = field;
            }
          }
        }
        b += long;
      }
      a += wide;
    }
  };

  for (const { x, y } of farms) {
    farm(x, y, 3 + Math.floor(rng() * 2));
  }

  const wanted = Math.round(CLIMATES[climate].farmland * scale);
  let made = 0;
  for (let attempt = 0; attempt < wanted * 80 && made < wanted; attempt++) {
    const x = 3 + Math.floor(rng() * (size - 6));
    const y = 3 + Math.floor(rng() * (size - 6));
    if (
      site(x, y) &&
      middles.every((other) => Math.hypot(other.x - x, other.y - y) >= FARM_GAP)
    ) {
      farm(x, y, 2 + Math.floor(rng() * 2));
      made++;
    }
  }

  return fields;
}
