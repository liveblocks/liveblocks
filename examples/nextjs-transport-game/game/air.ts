import { AIRPORT_DEPTH, AIRPORT_MARGIN, AIRPORT_WIDTH } from "./constants";

// The tiles that an airport would cover, for the tile of it that the
// pointer is on: row by row, from its back corner. None if that is too
// close to the edge of the map.
export function airportTiles(size: number, anchor: number) {
  const x = (anchor % size) - 1;
  const y = Math.floor(anchor / size) - 1;
  const tiles: number[] = [];
  if (
    x < AIRPORT_MARGIN ||
    y < AIRPORT_MARGIN ||
    x + AIRPORT_WIDTH > size - AIRPORT_MARGIN ||
    y + AIRPORT_DEPTH > size - AIRPORT_MARGIN
  ) {
    return tiles;
  }
  for (let row = 0; row < AIRPORT_DEPTH; row++) {
    for (let column = 0; column < AIRPORT_WIDTH; column++) {
      tiles.push((y + row) * size + x + column);
    }
  }
  return tiles;
}

// The tile of an airport that its hangar stands on, at the end of its back
// row. It is a depot, and the other tiles are a station. `tiles` are the
// tiles of the airport, or of that station: either way the first is its
// back corner.
export function hangarOf(tiles: readonly number[]) {
  return tiles[0] + AIRPORT_WIDTH - 1;
}

// The tiles of its runway, from west to east
export function runwayOf(size: number, tiles: readonly number[]) {
  const runway: number[] = [];
  for (let column = 0; column < AIRPORT_WIDTH; column++) {
    runway.push(tiles[0] + size + column);
  }
  return runway;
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
const EAST = 0;
const WEST = 4;
// How far a plane flies straight on after its runway, in tiles
const RUN_UP = 2;
// How far out a plane lines up with the runway that it is going to land on,
// in tiles. That is where it is given the runway, or sent around again.
const FINAL = 6;
// How many steps each of the eight legs of a lap around takes
const HOLD = 2;
// How many tiles of a path a lap around is: a step on a diagonal is two
export const LAP = 12 * HOLD;
// What a turn counts as, in tiles, so that planes would rather fly straight
const TURN = 0.3;

const routes = new Map<string, number[] | null>();
const MAX_ROUTES = 500;

// The way for a plane from the tile of a runway that it stands on to
// another airport, as tiles that each touch the next. It rolls to the far
// end of its runway and takes off, flies in straight lines and diagonals
// that it turns between by half a right angle at a time, lines up with the
// other runway some way out, and comes down to stop at its far end. `from`
// and `to` are the tiles of the two airports.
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
    route = findFlightPath(size, at, runwayOf(size, from), runwayOf(size, to));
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

// The sides that a plane at (x, y), lined up with a runway to its east
// (`toward` 1) or its west (-1), can go around on while it waits for the
// runway: to the south (1) or to the north (-1), where the map has room
function sidesAt(size: number, x: number, y: number, toward: number) {
  const back = x - 2 * HOLD * toward;
  const on = x + HOLD * toward;
  if (Math.min(back, on) < 0 || Math.max(back, on) >= size) {
    return [];
  }
  return [1, -1].filter((side) => {
    const far = y + 3 * HOLD * side;
    return far >= 0 && far < size;
  });
}

export function holdingSides(size: number, fix: number, toward: number) {
  return sidesAt(size, fix % size, Math.floor(fix / size), toward);
}

// A lap around for a plane that isn't given the runway at `fix`: eight
// legs that bring it back to where it was, heading the same way. Like the
// way in to the runway, it starts with a tile straight on, so nothing
// changes for a plane that is nearly there. The tiles after `fix`, up to
// `fix` again.
export function holdingLap(
  size: number,
  fix: number,
  toward: number,
  side: number
) {
  const legs = [
    [toward, side],
    [0, side],
    [-toward, side],
    [-toward, 0],
    [-toward, -side],
    [0, -side],
    [toward, -side],
    [toward, 0],
  ];
  let x = fix % size;
  let y = Math.floor(fix / size);
  const lap: number[] = [];
  for (const [dx, dy] of legs) {
    for (let step = 0; step < HOLD; step++) {
      x += dx;
      if (dx !== 0 && dy !== 0) {
        lap.push(y * size + x);
      }
      y += dy;
      lap.push(y * size + x);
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
  const west = index >= runway.length / 2;
  const path = west
    ? runway.slice(0, index + 1).reverse()
    : runway.slice(index);
  const step = west ? -1 : 1;
  for (let ahead = 0; ahead < RUN_UP; ahead++) {
    path.push(path[path.length - 1] + step);
  }

  // Either way onto the other runway: from the west of it heading east, or
  // from the east of it heading west. Only from where there is room to go
  // around, which close to the edge of the map is one of the two.
  const last = goal.length - 1;
  const row = Math.floor(goal[0] / size);
  const goals = new Map<number, readonly number[]>();
  if (sidesAt(size, (goal[0] % size) - FINAL, row, 1).length > 0) {
    goals.set((goal[0] - FINAL) * 8 + EAST, goal);
  }
  if (sidesAt(size, (goal[last] % size) + FINAL, row, -1).length > 0) {
    goals.set((goal[last] + FINAL) * 8 + WEST, [...goal].reverse());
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
  const start = path[path.length - 1] * 8 + (west ? WEST : EAST);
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
  const toward = landing[0] > path[path.length - 1] ? 1 : -1;
  for (let ahead = 1; ahead < FINAL; ahead++) {
    path.push(path[path.length - 1] + toward);
  }
  path.push(...landing);
  return path;
}
