import type {
  BridgeData,
  DepotData,
  GroundTransport,
  SignalData,
  TrackKind,
  Transport,
} from "./types";
import { WATER, type World } from "./world";

// Which tiles have a road or a railway on them, including the streets that
// towns start with, and which tiles ships can sail on: the water the map
// came with, and the canals players dug. Rebuilt from Storage whenever
// someone builds something.
export type Network = {
  size: number;
  road: Uint8Array;
  rail: Uint8Array;
  canal: Uint8Array;
  water: Uint8Array;
  // For every railway tile, the pieces of track on it: see `PIECES`. Only
  // the ones that lead somewhere are here.
  track: Uint16Array;
  // The sides of the tile that its track runs to another railway tile by,
  // as direction bits
  links: Uint8Array;
  // Tile → the signal beside its track
  signals: ReadonlyMap<number, SignalData>;
  // Tile → the depot on it
  depots: ReadonlyMap<number, DepotData>;
  // Tile → the bridge over it. `road` and `rail` only say what is on the
  // ground: of a bridge, that is its two ramps.
  bridges: ReadonlyMap<number, BridgeData>;
};

export const NORTH = 1;
export const EAST = 2;
export const SOUTH = 4;
export const WEST = 8;
export const SIDES: readonly number[] = [NORTH, EAST, SOUTH, WEST];

// Whether a side is east or west, as opposed to north or south
export function isAlongX(side: number) {
  return side === EAST || side === WEST;
}

export function opposite(side: number) {
  return side === NORTH
    ? SOUTH
    : side === SOUTH
      ? NORTH
      : side === EAST
        ? WEST
        : EAST;
}

// The tile next to `tile` on that side, or -1 past the edge of the map
export function neighbor(size: number, tile: number, side: number) {
  const x = tile % size;
  if (side === NORTH) {
    return tile >= size ? tile - size : -1;
  }
  if (side === SOUTH) {
    return tile + size < size * size ? tile + size : -1;
  }
  if (side === EAST) {
    return x < size - 1 ? tile + 1 : -1;
  }
  return x > 0 ? tile - 1 : -1;
}

// Which side of `from` the tile `to` is on. They must be next to each
// other.
export function sideToward(size: number, from: number, to: number) {
  const step = to - from;
  return step === -size
    ? NORTH
    : step === size
      ? SOUTH
      : step === 1
        ? EAST
        : WEST;
}

// A number from 0 to 3 for each side, for packing sides into keys
export function sideIndex(side: number) {
  return side === NORTH ? 0 : side === EAST ? 1 : side === SOUTH ? 2 : 3;
}

// The track on a railway tile is made of pieces. Each runs from one side of
// the tile to another: straight across it, or diagonally across one of its
// corners. These are the two sides of each piece, and a tile's track is a
// mask with one bit for each of them. A train only gets from one side of a
// tile to another where there is a piece between the two, so a tile can
// hold a junction that branches one way and not the other.
export const PIECES: readonly number[] = [
  NORTH | SOUTH,
  EAST | WEST,
  NORTH | EAST,
  EAST | SOUTH,
  SOUTH | WEST,
  WEST | NORTH,
];
const PIECE_BITS = (1 << PIECES.length) - 1;

// The bit of the piece between two sides of a tile
export function pieceBetween(a: number, b: number) {
  return 1 << PIECES.indexOf(a | b);
}

// Where a line ends, its last tile has a stub: track from one side of the
// tile to its middle. Stubs have the four bits after those of the pieces.
export function stubAt(side: number) {
  return side << PIECES.length;
}

// The sides of a tile that the pieces and stubs of a mask run to
export function sidesOf(track: number) {
  let sides = track >> PIECES.length;
  for (let index = 0; index < PIECES.length; index++) {
    if (track & (1 << index)) {
      sides |= PIECES[index];
    }
  }
  return sides;
}

// The pieces of a mask that run to a side of the tile
export function piecesAt(track: number, side: number) {
  let pieces = 0;
  for (let index = 0; index < PIECES.length; index++) {
    if (track & (1 << index) && PIECES[index] & side) {
      pieces |= 1 << index;
    }
  }
  return pieces;
}

// Whether a tile's track is one plain piece: no junction, no crossing, and
// not the end of a line
export function isPlainTrack(track: number) {
  return track !== 0 && (track & (track - 1)) === 0 && track <= PIECE_BITS;
}

// The track of a tile without what ran to one of its sides. The pieces
// that did leave a stub behind, unless other track runs to where they came
// from.
export function withoutSide(track: number, side: number) {
  let left = track & ~piecesAt(track, side) & ~stubAt(side);
  for (const other of SIDES) {
    if (
      other !== side &&
      track & pieceBetween(side, other) &&
      !(sidesOf(left) & other)
    ) {
      left |= stubAt(other);
    }
  }
  return left;
}

// What of a tile's track leads somewhere. `stored` is what was built on a
// tile, and `isOpen` whether what is on the next tile runs up to a side of
// this one. A piece that only does so on one side counts as a stub.
export function liveTrack(stored: number, isOpen: (side: number) => boolean) {
  let open = 0;
  for (const side of SIDES) {
    if (sidesOf(stored) & side && isOpen(side)) {
      open |= side;
    }
  }
  let track = 0;
  for (let index = 0; index < PIECES.length; index++) {
    if (stored & (1 << index) && (PIECES[index] & open) === PIECES[index]) {
      track |= 1 << index;
    }
  }
  return track | stubAt(open & ~sidesOf(track));
}

export function buildNetwork(
  world: World,
  roads: Iterable<string>,
  rails: Iterable<string>,
  canals: Iterable<string>,
  railPieces: Readonly<Record<string, number>> = {},
  signals: Readonly<Record<string, SignalData>> = {},
  depots: Readonly<Record<string, DepotData>> = {},
  bridges: Readonly<Record<string, BridgeData>> = {}
): Network {
  const { size } = world;
  const road = Uint8Array.from(world.townRoads);
  const rail = new Uint8Array(size * size);
  for (const key of roads) {
    road[Number(key)] = 1;
  }
  for (const key of rails) {
    rail[Number(key)] = 1;
  }
  const canal = new Uint8Array(size * size);
  const water = world.terrain.map((terrain) => (terrain === WATER ? 1 : 0));
  for (const key of canals) {
    canal[Number(key)] = 1;
    water[Number(key)] = 1;
  }

  const depotMap = new Map<number, DepotData>();
  for (const [key, depot] of Object.entries(depots)) {
    depotMap.set(Number(key), depot);
  }
  // The bridges of towns, and those of companies
  const bridgeMap = new Map<number, BridgeData>(world.townBridges);
  for (const [key, bridge] of Object.entries(bridges)) {
    bridgeMap.set(Number(key), bridge);
  }

  // Two railway tiles are joined when the track of each runs to the other.
  // Track also runs up to the doors of an engine shed.
  const track = new Uint16Array(size * size);
  const links = new Uint8Array(size * size);
  for (const [key, stored] of Object.entries(railPieces)) {
    const tile = Number(key);
    if (!rail[tile]) {
      continue;
    }
    let joined = 0;
    track[tile] = liveTrack(stored, (side) => {
      const other = neighbor(size, tile, side);
      if (other < 0) {
        return false;
      }
      if (rail[other] && sidesOf(railPieces[other] ?? 0) & opposite(side)) {
        joined |= side;
        return true;
      }
      // The track on a ramp goes on over the bridge
      const ramp = bridgeMap.get(tile);
      if (ramp?.kind === "rail" && ramp.low === opposite(side)) {
        joined |= side;
        return true;
      }
      const depot = depotMap.get(other);
      return depot?.kind === "rail" && depot.side === opposite(side);
    });
    links[tile] = joined;
  }

  const signalMap = new Map<number, SignalData>();
  for (const [key, signal] of Object.entries(signals)) {
    // A signal only means something where its track still runs
    const side = signal.side & links[Number(key)];
    if (side) {
      signalMap.set(Number(key), { ...signal, side });
    }
  }

  return {
    size,
    road,
    rail,
    canal,
    water,
    track,
    links,
    signals: signalMap,
    depots: depotMap,
    bridges: bridgeMap,
  };
}

// Whether a vehicle that crosses a tile going `heading` is up on a bridge
// there, and not on the ground under it. A road or a railway never runs
// along under a bridge of its own kind, so which way a vehicle is going
// tells where it is. On a ramp it still counts as on the ground: nothing
// can be under a ramp.
export function isOnBridge(
  network: Network,
  kind: Transport,
  tile: number,
  heading: number
) {
  const bridge = heading !== 0 ? network.bridges.get(tile) : undefined;
  return (
    bridge !== undefined &&
    bridge.kind === kind &&
    bridge.low === undefined &&
    bridge.alongX === isAlongX(heading)
  );
}

// Every tile of the bridge that a tile is part of, from one ramp to the
// other
export function bridgeTiles(
  size: number,
  bridgeAt: (tile: number) => Pick<BridgeData, "alongX" | "low"> | undefined,
  tile: number
) {
  const bridge = bridgeAt(tile);
  if (!bridge) {
    return [];
  }
  const tiles = [tile];
  const [back, ahead] = bridge.alongX ? [WEST, EAST] : [NORTH, SOUTH];
  for (const side of [back, ahead]) {
    let at = tile;
    // A ramp is where the bridge ends, on the side that it comes down to
    while (bridgeAt(at)?.low !== side) {
      at = neighbor(size, at, side);
      if (at < 0 || bridgeAt(at)?.alongX !== bridge.alongX) {
        break;
      }
      tiles.push(at);
    }
  }
  return tiles;
}

// The sides by which the road on a tile joins the roads next to it, on the
// ground. Roads join wherever they touch, except at a road bridge: a ramp
// only joins the road at its foot, and a road under the bridge doesn't join
// the tiles that the bridge runs on to.
export function roadSides(network: Network, tile: number) {
  const { size, road, bridges } = network;
  const joins = (at: number, side: number) => {
    const bridge = bridges.get(at);
    return (
      bridge?.kind !== "road" ||
      (bridge.low === undefined
        ? bridge.alongX !== isAlongX(side)
        : bridge.low === side)
    );
  };
  let mask = 0;
  for (const side of SIDES) {
    const other = neighbor(size, tile, side);
    if (
      other >= 0 &&
      road[other] &&
      joins(tile, side) &&
      joins(other, opposite(side))
    ) {
      mask |= side;
    }
  }
  return mask;
}

// Where a road vehicle can get to from a tile: `up` says whether it is on
// a bridge there. Calls `visit` with each tile next to it that it can drive
// to, the side that is on, and whether it is up on a bridge there.
function roadSteps(
  network: Network,
  tile: number,
  up: boolean,
  visit: (other: number, side: number, up: boolean) => void
) {
  const { size, bridges } = network;
  const bridge = bridges.get(tile);
  if (!up) {
    const sides = roadSides(network, tile);
    for (const side of SIDES) {
      if (sides & side) {
        visit(neighbor(size, tile, side), side, false);
      }
    }
  }
  if (bridge?.kind !== "road" || (!up && bridge.low === undefined)) {
    return;
  }
  // Along the bridge, from a ramp or from the tile before
  for (const side of bridge.alongX ? [WEST, EAST] : [NORTH, SOUTH]) {
    const other = neighbor(size, tile, side);
    const next = other >= 0 ? bridges.get(other) : undefined;
    if (
      side !== bridge.low &&
      next?.kind === "road" &&
      next.alongX === bridge.alongX &&
      next.low !== opposite(side)
    ) {
      visit(other, side, next.low === undefined);
    }
  }
}

// The shortest way by road from a tile to the nearest of some other tiles,
// over bridges too, as a list of tiles including both ends. Among equally
// short ways, it prefers the one with the fewest turns.
export function findRoadPath(
  network: Network,
  from: number,
  to: number | readonly number[],
  fromBridge = false
): number[] | null {
  const { size, road } = network;
  // A bus rerouting mid-trip may be on the deck, not the road underneath.
  const start = from * 2 + (fromBridge ? 1 : 0);
  const goals = (typeof to === "number" ? [to] : to).filter(
    (tile) => road[tile]
  );
  if ((!fromBridge && !road[from]) || goals.length === 0) {
    return null;
  }
  if (!fromBridge && goals.includes(from)) {
    return [from];
  }

  // Every tile counts twice: on the ground, and up on a bridge. Breadth
  // first, outward from the destinations.
  const distance = new Int32Array(size * size * 2).fill(-1);
  const queue = new Int32Array(size * size * 2);
  let head = 0;
  let tail = 0;
  for (const goal of goals) {
    distance[goal * 2] = 0;
    queue[tail++] = goal * 2;
  }
  while (head < tail && distance[start] === -1) {
    const cell = queue[head++];
    roadSteps(network, cell >> 1, (cell & 1) === 1, (other, _side, up) => {
      const next = other * 2 + (up ? 1 : 0);
      if (distance[next] === -1) {
        distance[next] = distance[cell] + 1;
        queue[tail++] = next;
      }
    });
  }
  if (distance[start] === -1) {
    return null;
  }

  // Walk downhill toward a destination, going straight whenever possible
  const path = [from];
  let cell = start;
  let direction = 0;
  while (distance[cell] !== 0) {
    let chosen = -1;
    let chosenSide = 0;
    roadSteps(network, cell >> 1, (cell & 1) === 1, (other, side, up) => {
      const next = other * 2 + (up ? 1 : 0);
      if (
        distance[next] === distance[cell] - 1 &&
        (chosen === -1 || side === direction)
      ) {
        chosen = next;
        chosenSide = side;
      }
    });
    cell = chosen;
    direction = chosenSide;
    path.push(cell >> 1);
  }
  return path;
}

// Recheck the remaining route after a map edit. A tile may still have a
// road or railway underneath a demolished bridge, so check the joins too.
export function canFollowPath(
  network: Network,
  kind: GroundTransport,
  path: readonly number[],
  start: number
) {
  const { size } = network;
  for (let i = start; i < path.length; i++) {
    const tile = path[i];
    const heading = i > 0 ? sideToward(size, path[i - 1], tile) : 0;
    const up = isOnBridge(network, kind, tile, heading);
    if (!up && !network[kind][tile]) {
      return false;
    }
    if (kind === "water" || i === path.length - 1) {
      continue;
    }
    const next = path[i + 1];
    if (kind === "rail") {
      // At the head only the way out matters. The piece behind the train
      // may already be gone. On a bridge the heading identifies the deck.
      const arrived = i === start && !up ? 0 : heading;
      if (!canRun(network, tile, arrived, sideToward(size, tile, next))) {
        return false;
      }
    } else {
      let connected = false;
      roadSteps(network, tile, up, (other) => {
        if (other === next) {
          connected = true;
        }
      });
      if (!connected) {
        return false;
      }
    }
  }
  return true;
}

export function gridOf(network: Network, kind: "road" | "water") {
  return network[kind];
}

// Bitmask of the neighbors a road tile connects to: every adjacent tile
// that has a road too
export function connectionsAt(grid: Uint8Array, size: number, tile: number) {
  let mask = 0;
  for (const side of SIDES) {
    const other = neighbor(size, tile, side);
    if (other >= 0 && grid[other]) {
      mask |= side;
    }
  }
  return mask;
}

// How many sides a mask has
export function countSides(mask: number) {
  return (mask & 1) + ((mask >> 1) & 1) + ((mask >> 2) & 1) + ((mask >> 3) & 1);
}

// Whether a tile of water has a lane each way, so that two ships going
// opposite ways pass each other on it. Open water has, and so has a canal,
// like a road. Where canals meet, or one runs along other water, there is
// room for one ship at a time, like at a road junction.
export function hasShipLanes(network: Network, tile: number) {
  return (
    network.canal[tile] !== 1 ||
    countSides(connectionsAt(network.water, network.size, tile)) < 3
  );
}

// Whether a tile is out on open water: nothing but water on it and all
// around it, with no canal, bridge or dock. A ship has room to leave its
// lane there, to go round another one.
export function isOpenWater(
  network: Network,
  tile: number,
  isDock: (tile: number) => boolean
) {
  const { size } = network;
  const x = tile % size;
  const y = Math.floor(tile / size);
  if (x < 1 || y < 1 || x > size - 2 || y > size - 2) {
    return false;
  }
  for (let down = -1; down <= 1; down++) {
    for (let across = -1; across <= 1; across++) {
      const at = tile + down * size + across;
      if (
        network.water[at] !== 1 ||
        network.canal[at] === 1 ||
        network.bridges.has(at) ||
        isDock(at)
      ) {
        return false;
      }
    }
  }
  return true;
}

// What a tile of a ship's path costs: one that the path goes straight across,
// one where it turns, and the first or the last. The same lengths as in
// `groundTable` in motion.ts, as whole numbers, so that two ways that are
// as long as each other also add up to the same.
const STRAIGHT_COST = 10_000;
const TURN_COST = 7071;
const END_COST = 5000;
// And what changing course costs: next to nothing, which makes it only
// decide between ways that are as long as each other
const COURSE_COST = 10;
const STEPS = 4;

// The shortest way for a ship over a grid from a tile to the nearest of
// some other tiles, as a list of tiles including both ends, each next to
// the one before. A ship cuts the corners of its path: it sails straight
// from one edge of a tile to the next, so a path that turns at every tile is
// a diagonal line, and shorter than one that goes around the corner. This
// finds the path that is shortest sailed that way. Among paths as short, it
// prefers the one that changes course the fewest times.
export function findPath(
  grid: Uint8Array,
  size: number,
  from: number,
  to: number | readonly number[]
): number[] | null {
  const goals = (typeof to === "number" ? [to] : to).filter(
    (tile) => grid[tile]
  );
  if (!grid[from] || goals.length === 0) {
    return null;
  }
  if (goals.includes(from)) {
    return [from];
  }

  // How many tiles it is to a destination from every tile that is closer
  // to one than `from` is. That says whether there is a way at all, without
  // looking for the shortest one over all of the water.
  const steps = new Int32Array(size * size).fill(-1);
  const queue = new Int32Array(size * size);
  let head = 0;
  let tail = 0;
  for (const goal of goals) {
    steps[goal] = 0;
    queue[tail++] = goal;
  }
  while (head < tail && steps[from] === -1) {
    const tile = queue[head++];
    for (const side of SIDES) {
      const other = neighbor(size, tile, side);
      if (other >= 0 && grid[other] && steps[other] === -1) {
        steps[other] = steps[tile] + 1;
        queue[tail++] = other;
      }
    }
  }
  if (steps[from] === -1) {
    return null;
  }

  // No way from a tile to a destination is shorter than this: than a
  // straight line to it, and than a turn at every tile on the way
  const goalX = goals.map((goal) => goal % size);
  const goalY = goals.map((goal) => Math.floor(goal / size));
  const atLeast = (tile: number) => {
    if (steps[tile] === 0) {
      return 0;
    }
    const x = tile % size;
    const y = Math.floor(tile / size);
    let line = Infinity;
    for (let goal = 0; goal < goals.length; goal++) {
      line = Math.min(line, Math.hypot(goalX[goal] - x, goalY[goal] - y));
    }
    const tiles = steps[tile] === -1 ? steps[from] : steps[tile];
    return Math.max(
      Math.floor((line - 0.5) * (STRAIGHT_COST - 1)),
      tiles * TURN_COST + END_COST
    );
  };

  // What the search is over: a tile, the step that the path took onto it,
  // and the one before that, which together say whether it turns on the
  // next tile and whether it changes course. A destination is where a path
  // ends, so the cost of getting onto one is that of the whole path.
  const stateOf = (tile: number, step: number, before: number) =>
    (tile * STEPS + step) * STEPS + before;
  const cost = new Int32Array(size * size * STEPS * STEPS).fill(-1);
  const cameFrom = new Int32Array(size * size * STEPS * STEPS).fill(-1);

  // The states to look at next, with the one that can make the shortest
  // path first
  const heap: number[] = [];
  const order: number[] = [];
  const push = (state: number, key: number) => {
    let at = heap.length;
    heap.push(state);
    order.push(key);
    while (at > 0) {
      const parent = (at - 1) >> 1;
      if (order[parent] <= key) {
        break;
      }
      heap[at] = heap[parent];
      order[at] = order[parent];
      at = parent;
    }
    heap[at] = state;
    order[at] = key;
  };
  const pop = () => {
    const first = heap[0];
    const state = heap.pop()!;
    const key = order.pop()!;
    const length = heap.length;
    let at = 0;
    while (length > 0) {
      let child = at * 2 + 1;
      if (child >= length) {
        break;
      }
      if (child + 1 < length && order[child + 1] < order[child]) {
        child++;
      }
      if (order[child] >= key) {
        break;
      }
      heap[at] = heap[child];
      order[at] = order[child];
      at = child;
    }
    if (length > 0) {
      heap[at] = state;
      order[at] = key;
    }
    return first;
  };

  const reach = (state: number, total: number, previous: number) => {
    if (cost[state] === -1 || total < cost[state]) {
      cost[state] = total;
      cameFrom[state] = previous;
      push(state, total + atLeast(Math.floor(state / (STEPS * STEPS))));
    }
  };

  for (let step = 0; step < STEPS; step++) {
    const next = neighbor(size, from, SIDES[step]);
    if (next >= 0 && grid[next]) {
      reach(
        stateOf(next, step, step),
        END_COST + (steps[next] === 0 ? END_COST : 0),
        -1
      );
    }
  }

  while (heap.length > 0) {
    const state = pop();
    const tile = Math.floor(state / (STEPS * STEPS));
    if (steps[tile] === 0) {
      const path: number[] = [];
      for (let at = state; at !== -1; at = cameFrom[at]) {
        path.push(Math.floor(at / (STEPS * STEPS)));
      }
      path.push(from);
      return path.reverse();
    }
    const step = Math.floor(state / STEPS) % STEPS;
    const before = state % STEPS;
    for (let turn = 0; turn < STEPS; turn++) {
      // Not back the way it came
      if (turn === (step + 2) % STEPS) {
        continue;
      }
      const next = neighbor(size, tile, SIDES[turn]);
      if (next < 0 || !grid[next]) {
        continue;
      }
      let total =
        cost[state] +
        (turn === step ? STRAIGHT_COST : TURN_COST) +
        (turn === before ? 0 : COURSE_COST);
      if (steps[next] === 0) {
        total += END_COST + (turn === step ? 0 : COURSE_COST);
      }
      reach(stateOf(next, turn, step), total, state);
    }
  }
  return null;
}

// Whether a train that came onto a railway tile heading for `arrived` (a
// side, or 0 for a train that can leave either way) can go on out of the
// given side: there has to be a piece of track from where it came in to
// there. A one-way signal on the next tile that faces this way stops it.
// With `anyCorner` it also gets from one piece onto another where the two
// meet in a point at a side of the tile, which no train can do.
export function canRun(
  network: Network,
  tile: number,
  arrived: number,
  side: number,
  anyCorner = false
) {
  if (isOnBridge(network, "rail", tile, arrived)) {
    // Straight on, to the end of the bridge
    return side === arrived;
  }
  const from = opposite(arrived);
  const track = network.track[tile];
  if (
    !(network.links[tile] & side) ||
    (arrived !== 0 &&
      (side === from ||
        !(
          track & pieceBetween(from, side) ||
          (anyCorner &&
            SIDES.some(
              (tip) =>
                tip !== from &&
                tip !== side &&
                track & pieceBetween(from, tip) &&
                track & pieceBetween(tip, side)
            ))
        )))
  ) {
    return false;
  }
  const signal = network.signals.get(neighbor(network.size, tile, side));
  return !(signal?.kind === "oneway" && signal.side & opposite(side));
}

// Whether a train that went `first`, then `second`, then `third` (three
// sides, from tile to tile) turned a right angle: from one diagonal straight
// onto the one across it. Trains can't take a corner that tight.
export function isSharpTurn(first: number, second: number, third: number) {
  return first !== 0 && first !== second && third === opposite(first);
}

// The cheapest way for a train from a tile to one of the tiles where
// `isGoal` holds, as a list of tiles including both ends. A train never
// turns around on the spot: one that is heading for `heading` (a side, or 0
// for a train that can leave either way) doesn't set off the other way. It
// follows the pieces of track, and never turns a right angle. `isGoal` is
// given the side the train arrives from. Every tile costs 1, or less where
// the train cuts the corner on a diagonal, plus whatever `extra` says: that
// keeps trains away from busy tracks. With `anyCorner` it does turn right
// angles: no train drives that way, but it tells a missing railway from one
// with a corner that is too tight.
export function findRailPath(
  network: Network,
  from: number,
  heading: number,
  isGoal: (tile: number, heading: number) => boolean,
  extra?: (tile: number) => number,
  anyCorner = false
): number[] | null {
  const { size } = network;
  // Where a train can go next depends on how it got to a tile: by which
  // side it came in, and by which one it came onto the tile before
  type Step = {
    tile: number;
    arrived: number;
    before: number;
    cost: number;
    previous: Step | null;
  };
  const keyOf = (tile: number, arrived: number, before: number) =>
    tile * 25 +
    (arrived === 0 ? 0 : 1 + sideIndex(arrived)) * 5 +
    (before === 0 ? 0 : 1 + sideIndex(before));
  const start: Step = {
    tile: from,
    arrived: heading,
    before: 0,
    cost: 0,
    previous: null,
  };
  const best = new Map<number, number>([[keyOf(from, heading, 0), 0]]);
  const done = new Set<number>();
  // Railways are small next to the map: a plain list does for a queue
  const open = [start];

  while (open.length > 0) {
    let nearest = 0;
    for (let index = 1; index < open.length; index++) {
      if (open[index].cost < open[nearest].cost) {
        nearest = index;
      }
    }
    const step = open[nearest];
    open[nearest] = open[open.length - 1];
    open.pop();
    const key = keyOf(step.tile, step.arrived, step.before);
    if (done.has(key)) {
      continue;
    }
    done.add(key);

    const { tile, arrived } = step;
    if (step.previous && isGoal(tile, arrived)) {
      const path: number[] = [];
      for (let at: Step | null = step; at; at = at.previous) {
        path.push(at.tile);
      }
      return path.reverse();
    }

    for (const side of SIDES) {
      if (
        !canRun(network, tile, arrived, side, anyCorner) ||
        (!anyCorner && isSharpTurn(step.before, arrived, side))
      ) {
        continue;
      }
      const other = neighbor(size, tile, side);
      const length = arrived !== 0 && side !== arrived ? Math.SQRT1_2 : 1;
      const cost = step.cost + length + (extra?.(other) ?? 0);
      // Only a turn can be followed by one that is too tight
      const before = arrived !== side ? arrived : 0;
      const next = keyOf(other, side, before);
      if (!done.has(next) && cost < (best.get(next) ?? Infinity)) {
        best.set(next, cost);
        open.push({ tile: other, arrived: side, before, cost, previous: step });
      }
    }
  }
  return null;
}

const blockCache = new WeakMap<Network, Map<number, readonly number[]>>();

// What stands for a tile of railway in a block: the track on the ground,
// or the track up on a bridge over it
export function railCell(tile: number, up: boolean) {
  return tile * 2 + (up ? 1 : 0);
}

// The block of track that starts at `tile` for a train that enters it from
// its `side`: every tile it could get to without passing a signal, as what
// `railCell` gives for each. Signals are where one block ends and the next
// one starts. A bridge is part of the block that it runs on from, and not
// of the one under it.
export function blockFrom(network: Network, tile: number, side: number) {
  let cache = blockCache.get(network);
  if (!cache) {
    cache = new Map();
    blockCache.set(network, cache);
  }
  const key = tile * 4 + sideIndex(side);
  const cached = cache.get(key);
  if (cached) {
    return cached;
  }

  const { size, signals } = network;
  const first = railCell(
    tile,
    isOnBridge(network, "rail", tile, opposite(side))
  );
  const block = [first];
  const seen = new Set(block);
  for (let index = 0; index < block.length; index++) {
    const at = block[index] >> 1;
    const up = (block[index] & 1) === 1;
    const bridge = network.bridges.get(at);
    for (const out of SIDES) {
      const other = neighbor(size, at, out);
      if (
        (block[index] === first && out === side) ||
        (up
          ? bridge?.alongX !== isAlongX(out)
          : !(network.links[at] & out) ||
            (signals.get(at)?.side ?? 0) & out ||
            (signals.get(other)?.side ?? 0) & opposite(out))
      ) {
        continue;
      }
      const cell = railCell(other, isOnBridge(network, "rail", other, out));
      if (!seen.has(cell)) {
        seen.add(cell);
        block.push(cell);
      }
    }
  }
  cache.set(key, block);
  return block;
}

// Whether track that runs to these sides of a tile runs straight through
// it, or ends on it: what a platform needs
export function isStraight(mask: number) {
  return (mask & (NORTH | SOUTH)) === mask || (mask & (EAST | WEST)) === mask;
}

// The tiles of a straight line from a tile toward another one, along
// whichever way that one is further off: what dragging a platform builds
export function straightLine(size: number, from: number, to: number) {
  const dx = (to % size) - (from % size);
  const dy = Math.floor(to / size) - Math.floor(from / size);
  const along = Math.abs(dx) >= Math.abs(dy);
  const step = along ? Math.sign(dx) : Math.sign(dy) * size;
  const tiles = [from];
  for (let count = Math.abs(along ? dx : dy); count > 0; count--) {
    tiles.push(tiles[tiles.length - 1] + step);
  }
  return tiles;
}

// The tiles of a line between two tiles that runs straight for one part
// and diagonally for the other: what dragging a railway builds. A diagonal
// is a staircase of tiles, one step along and one step across at a time,
// and a train cuts the corner of every one of them. The straight part comes
// first, or the diagonal one when the line is flipped.
export function railLine(
  size: number,
  from: number,
  to: number,
  flipped = false
) {
  const dx = (to % size) - (from % size);
  const dy = Math.floor(to / size) - Math.floor(from / size);
  const wide = Math.abs(dx) >= Math.abs(dy);
  const along = wide ? Math.sign(dx) : Math.sign(dy) * size;
  const across = wide ? Math.sign(dy) * size : Math.sign(dx);
  const stairs = Math.min(Math.abs(dx), Math.abs(dy));
  const straight = Math.abs(Math.abs(dx) - Math.abs(dy));

  const tiles = [from];
  let tile = from;
  const step = (by: number) => {
    tile += by;
    tiles.push(tile);
  };
  const run = () => {
    for (let count = 0; count < straight; count++) {
      step(along);
    }
  };
  const climb = (first: number, second: number) => {
    for (let count = 0; count < stairs; count++) {
      step(first);
      step(second);
    }
  };

  if (flipped) {
    climb(along, across);
    run();
  } else {
    run();
    climb(across, along);
  }
  return tiles;
}

// The line that dragging a railway from one tile to another builds. Of the
// two ways to lay it, it is the one that runs over less of the track that
// is already there: a second diagonal right next to another one then lies
// beside it, not on top of it. `flipped` asks for the other one.
export function railDragLine(
  network: Network,
  from: number,
  to: number,
  flipped = false
) {
  const lines = [false, true].map((each) =>
    railLine(network.size, from, to, each)
  );
  const [straightFirst, diagonalFirst] = lines.map(
    (tiles) => tiles.slice(1, -1).filter((tile) => network.rail[tile]).length
  );
  const best = diagonalFirst < straightFirst ? 1 : 0;
  return lines[flipped ? 1 - best : best];
}

// Every tile of the rectangle between two tiles, used when dragging the
// bulldozer. It is no more than `maxSide` tiles long or wide, counted from
// the first tile.
export function areaBetween(
  size: number,
  from: number,
  to: number,
  maxSide: number
) {
  const fromX = from % size;
  const fromY = Math.floor(from / size);
  const reach = (start: number, end: number) =>
    start +
    Math.sign(end - start) * Math.min(Math.abs(end - start), maxSide - 1);
  const toX = reach(fromX, to % size);
  const toY = reach(fromY, Math.floor(to / size));
  const tiles: number[] = [];
  for (let y = Math.min(fromY, toY); y <= Math.max(fromY, toY); y++) {
    for (let x = Math.min(fromX, toX); x <= Math.max(fromX, toX); x++) {
      tiles.push(y * size + x);
    }
  }
  return tiles;
}

// The tiles of an L-shaped line between two tiles, used when dragging to
// build a road or a canal. The longer side of the L comes first, or the
// shorter one when the line is flipped, which puts its corner on the other
// side.
export function lineBetween(
  size: number,
  from: number,
  to: number,
  flipped = false
) {
  let x = from % size;
  let y = Math.floor(from / size);
  const toX = to % size;
  const toY = Math.floor(to / size);
  const tiles = [from];

  const alongX = () => {
    while (x !== toX) {
      x += Math.sign(toX - x);
      tiles.push(y * size + x);
    }
  };
  const alongY = () => {
    while (y !== toY) {
      y += Math.sign(toY - y);
      tiles.push(y * size + x);
    }
  };

  if (Math.abs(toX - x) >= Math.abs(toY - y) !== flipped) {
    alongX();
    alongY();
  } else {
    alongY();
    alongX();
  }
  return tiles;
}
