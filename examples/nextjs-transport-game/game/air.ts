import { AIRPORT_DEPTH, AIRPORT_MARGIN, AIRPORT_WIDTH } from "./constants";

// An airport is a row of four tiles with its terminal, its tower and its
// hangar, and its runway beside it. It can stand four ways. `turns` is how
// many quarter turns clockwise it is from the way with the hangar at the
// east end of the back row and the runway to the south of it. The steps
// from one tile along the runway, and from the back row to the runway, as
// steps in x and y:
const ALONG: readonly (readonly [number, number])[] = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];
const ACROSS: readonly (readonly [number, number])[] = [
  [0, 1],
  [-1, 0],
  [0, -1],
  [1, 0],
];

// The tiles that an airport would cover, for the tile of it that the
// pointer is on: its back row and then its runway, both from the end away
// from the hangar. None if that is too close to the edge of the map.
export function airportTiles(size: number, anchor: number, turns = 0) {
  const [ux, uy] = ALONG[turns & 3];
  const [vx, vy] = ACROSS[turns & 3];
  const x = (anchor % size) - ux - vx;
  const y = Math.floor(anchor / size) - uy - vy;
  const tiles: number[] = [];
  for (let row = 0; row < AIRPORT_DEPTH; row++) {
    for (let column = 0; column < AIRPORT_WIDTH; column++) {
      const tx = x + column * ux + row * vx;
      const ty = y + column * uy + row * vy;
      if (
        tx < AIRPORT_MARGIN ||
        ty < AIRPORT_MARGIN ||
        tx >= size - AIRPORT_MARGIN ||
        ty >= size - AIRPORT_MARGIN
      ) {
        return [];
      }
      tiles.push(ty * size + tx);
    }
  }
  return tiles;
}

export type Airport = {
  // All of its tiles, in the order of `airportTiles`
  tiles: readonly number[];
  turns: number;
};

const airports = new WeakMap<readonly number[], Airport | null>();

// The airport that the tiles of a station of planes are part of. The
// station is all of the airport but its hangar, which is a depot, and
// which way the airport stands shows from the corner that the station
// leaves out. Null for tiles that aren't an airport's.
export function airportOf(size: number, station: readonly number[]) {
  let airport = airports.get(station);
  if (airport !== undefined) {
    return airport;
  }
  airport = null;
  for (let turns = 0; turns < 4 && airport === null; turns++) {
    const [ux, uy] = ALONG[turns];
    const [vx, vy] = ACROSS[turns];
    // Its back corner away from the hangar is one of the station's tiles
    for (const corner of station) {
      const tiles = airportTiles(
        size,
        corner + ux + vx + (uy + vy) * size,
        turns
      );
      if (
        tiles.length === station.length + 1 &&
        !station.includes(hangarOf(tiles)) &&
        station.every((tile) => tiles.includes(tile))
      ) {
        airport = { tiles, turns };
        break;
      }
    }
  }
  airports.set(station, airport);
  return airport;
}

// The tile of an airport that its hangar stands on, at the end of its back
// row. It is a depot, and the other tiles are a station. `tiles` are the
// tiles of the airport, as `airportTiles` and `airportOf` give them.
export function hangarOf(tiles: readonly number[]) {
  return tiles[AIRPORT_WIDTH - 1];
}

// The tiles of its runway, from the end away from the hangar
export function runwayOf(tiles: readonly number[]) {
  return tiles.slice(AIRPORT_WIDTH);
}

// The eight ways a plane can head, clockwise from east, as steps in x and y
const HEADINGS: readonly (readonly [number, number])[] = [
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
  [0, -1],
  [1, -1],
];
// How far a plane flies straight on after its runway, in tiles
const RUN_UP = 2;
// How far out a plane lines up with the runway that it is going to land on,
// in tiles. That is where it is given the runway, or sent around again.
const FINAL = 6;
// How many steps each of the four diagonal legs of a lap around takes. The
// four straight ones between them take one less.
const HOLD = 3;
// How many tiles of a path a lap around is: a step on a diagonal is two
export const LAP = 12 * HOLD - 4;
// What a turn counts as, in tiles, so that planes would rather fly straight
const TURN = 0.3;

const routes = new Map<string, number[] | null>();
const MAX_ROUTES = 500;

// The way for a plane from the tile of a runway that it stands on to
// another airport, as tiles that each touch the next. It rolls to the far
// end of its runway and takes off, flies in straight lines and diagonals
// that it turns between by half a right angle at a time, lines up with the
// other runway some way out, and comes down to stop at its far end. `from`
// and `to` are the tiles of the stations of the two airports.
export function flightPath(
  size: number,
  at: number,
  from: readonly number[],
  to: readonly number[]
): number[] | null {
  if (from[0] === to[0]) {
    return [at];
  }
  const key = `${size} ${at} ${from[0]} ${to[0]}`;
  let route = routes.get(key);
  if (route === undefined) {
    const here = airportOf(size, from);
    const there = airportOf(size, to);
    route =
      here && there
        ? findFlightPath(size, at, runwayOf(here.tiles), runwayOf(there.tiles))
        : null;
    if (routes.size >= MAX_ROUTES) {
      routes.clear();
    }
    routes.set(key, route);
  }
  return route;
}

// Where along its path a plane is in line with the runway that it is going
// to land on, with `FINAL` tiles to go to it. The end of a path that is no
// flight: the way out of a hangar onto its own runway.
export function fixOf(path: readonly number[]) {
  const fix = path.length - AIRPORT_WIDTH - FINAL;
  return fix > 0 ? fix : path.length - 1;
}

// A step from a tile to the one next to it, as steps in x and y
function stepOf(step: number): readonly [number, number] {
  return Math.abs(step) === 1 ? [step, 0] : [0, Math.sign(step)];
}

// The sides that a plane at (x, y), lined up with a runway that is `toward`
// of it, can go around on while it waits for the runway: to the south or
// the east of its line (1) or to the north or the west of it (-1), where
// the map has room
function sidesAt(
  size: number,
  x: number,
  y: number,
  [tx, ty]: readonly [number, number]
) {
  const inside = (ahead: number, aside: number) => {
    const px = x + ahead * tx + aside * Math.abs(ty);
    const py = y + ahead * ty + aside * Math.abs(tx);
    return px >= 0 && py >= 0 && px < size && py < size;
  };
  return [1, -1].filter(
    (side) =>
      inside(1 - 2 * HOLD, 0) &&
      inside(HOLD, 0) &&
      inside(1 - 2 * HOLD, (3 * HOLD - 1) * side) &&
      inside(HOLD, (3 * HOLD - 1) * side)
  );
}

// `toward` is the step from `fix` to the next tile of the way in
export function holdingSides(size: number, fix: number, toward: number) {
  return sidesAt(size, fix % size, Math.floor(fix / size), stepOf(toward));
}

// A lap around for a plane that isn't given the runway at `fix`: eight
// legs that bring it back to where it was, heading the same way. Every
// other one is a diagonal, which starts with a step the way that the leg
// before it went. That makes all eight about as long on the ground, so
// that the plane turns as much all the way around, and the lap starts with
// a tile straight on like the way in to the runway does, so that nothing
// changes for a plane that is nearly there. The tiles after `fix`, up to
// `fix` again.
export function holdingLap(
  size: number,
  fix: number,
  toward: number,
  side: number
) {
  const [tx, ty] = stepOf(toward);
  const ahead = tx + ty * size;
  const aside = (Math.abs(ty) + Math.abs(tx) * size) * side;
  const legs = [
    [ahead, aside],
    [aside],
    [aside, -ahead],
    [-ahead],
    [-ahead, -aside],
    [-aside],
    [-aside, ahead],
    [ahead],
  ];
  let tile = fix;
  const lap: number[] = [];
  for (const steps of legs) {
    const length = steps.length > 1 ? HOLD : HOLD - 1;
    for (let step = 0; step < length; step++) {
      for (const each of steps) {
        tile += each;
        lap.push(tile);
      }
    }
  }
  return lap;
}

// The side that a plane went around on to get to `fix` of its path, if the
// tiles before it are a lap around: 0 if they aren't
export function lapSide(size: number, path: readonly number[], fix: number) {
  if (fix < LAP || fix + 1 >= path.length || path[fix - LAP] !== path[fix]) {
    return 0;
  }
  const toward = path[fix + 1] - path[fix];
  for (const side of [1, -1]) {
    const lap = holdingLap(size, path[fix], toward, side);
    if (lap.every((tile, index) => path[fix - LAP + 1 + index] === tile)) {
      return side;
    }
  }
  return 0;
}

function findFlightPath(
  size: number,
  at: number,
  runway: readonly number[],
  goal: readonly number[]
) {
  const index = runway.indexOf(at);
  if (index < 0) {
    return null;
  }
  // Down the runway, toward the end that is further away
  const back = index >= runway.length / 2;
  const path = back
    ? runway.slice(0, index + 1).reverse()
    : runway.slice(index);
  const step = (runway[1] - runway[0]) * (back ? -1 : 1);
  for (let ahead = 0; ahead < RUN_UP; ahead++) {
    path.push(path[path.length - 1] + step);
  }
  const headingOf = (step: number) => {
    const [dx, dy] = stepOf(step);
    return HEADINGS.findIndex((each) => each[0] === dx && each[1] === dy);
  };

  // Either way onto the other runway: in line with it from beyond either
  // of its ends. Only from where there is room to go around, which close to
  // the edge of the map is one of the two.
  const goals = new Map<number, readonly number[]>();
  for (const landing of [goal, [...goal].reverse()]) {
    const toward = landing[1] - landing[0];
    const [tx, ty] = stepOf(toward);
    const x = (landing[0] % size) - FINAL * tx;
    const y = Math.floor(landing[0] / size) - FINAL * ty;
    if (sidesAt(size, x, y, [tx, ty]).length > 0) {
      goals.set((y * size + x) * 8 + headingOf(toward), landing);
    }
  }
  if (goals.size === 0) {
    return null;
  }
  const remaining = (tile: number) => {
    let nearest = Infinity;
    for (const state of goals.keys()) {
      const dx = Math.abs(((state >> 3) % size) - (tile % size));
      const dy = Math.abs(
        Math.floor((state >> 3) / size) - Math.floor(tile / size)
      );
      nearest = Math.min(
        nearest,
        Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy)
      );
    }
    return nearest;
  };

  // The shortest way there, over states of a tile and a heading
  const start = path[path.length - 1] * 8 + headingOf(step);
  const cost = new Map([[start, 0]]);
  const previous = new Map<number, number>();
  const open: [estimate: number, state: number][] = [[0, start]];
  const done = new Set<number>();
  let found = -1;
  while (open.length > 0) {
    // The queue stays short enough for a linear scan
    let best = 0;
    for (let each = 1; each < open.length; each++) {
      if (open[each][0] < open[best][0]) {
        best = each;
      }
    }
    const [, state] = open[best];
    open[best] = open[open.length - 1];
    open.pop();
    if (done.has(state)) {
      continue;
    }
    done.add(state);
    if (goals.has(state)) {
      found = state;
      break;
    }
    const tile = state >> 3;
    const heading = state & 7;
    const x = tile % size;
    const y = Math.floor(tile / size);
    for (const turn of [0, 1, 7]) {
      const next = (heading + turn) & 7;
      const [dx, dy] = HEADINGS[next];
      if (x + dx < 0 || y + dy < 0 || x + dx >= size || y + dy >= size) {
        continue;
      }
      const other = ((y + dy) * size + x + dx) * 8 + next;
      const total =
        cost.get(state)! +
        (dx !== 0 && dy !== 0 ? Math.SQRT2 : 1) +
        (turn === 0 ? 0 : TURN);
      if (total < (cost.get(other) ?? Infinity)) {
        cost.set(other, total);
        previous.set(other, state);
        open.push([total + remaining(other >> 3), other]);
      }
    }
  }
  if (found < 0) {
    return null;
  }

  const flown: number[] = [];
  for (let state = found; state !== start; state = previous.get(state)!) {
    flown.push(state);
  }
  for (const state of flown.reverse()) {
    const [dx, dy] = HEADINGS[state & 7];
    // A diagonal is a step to the side and a step on, like for a train
    if (dx !== 0 && dy !== 0) {
      path.push((state >> 3) - dy * size);
    }
    path.push(state >> 3);
  }
  const landing = goals.get(found)!;
  const toward = landing[1] - landing[0];
  for (let ahead = 1; ahead < FINAL; ahead++) {
    path.push(path[path.length - 1] + toward);
  }
  path.push(...landing);
  return path;
}
