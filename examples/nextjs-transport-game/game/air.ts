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
// How far a plane flies straight on after its runway, and before the one
// it lands on, in tiles
const RUN_UP = 2;
// What a turn counts as, in tiles, so that planes would rather fly straight
const TURN = 0.3;

const routes = new Map<string, number[] | null>();
const MAX_ROUTES = 500;

// The way for a plane from the tile of a runway that it stands on to
// another airport, as tiles that each touch the next. It rolls to the far
// end of its runway and takes off, flies in straight lines and diagonals
// that it turns between by half a right angle at a time, and comes down in
// line with the other runway, to stop at its far end. `from` and `to` are
// the tiles of the two airports.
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
  // from the east of it heading west
  const last = goal.length - 1;
  const goals = new Map([
    [(goal[0] - RUN_UP) * 8 + EAST, goal],
    [(goal[last] + RUN_UP) * 8 + WEST, [...goal].reverse()],
  ]);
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
  for (let ahead = 1; ahead < RUN_UP; ahead++) {
    path.push(path[path.length - 1] + toward);
  }
  path.push(...landing);
  return path;
}
