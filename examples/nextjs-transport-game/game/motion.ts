import {
  AIR_CLEAR,
  AIR_CLOSE,
  AIR_HEAD,
  AIR_LANE,
  AIR_STACK,
  AIR_TURN,
  AIRPORT_WIDTH,
  BRAKING,
  CAR_COST,
  CAR_GAP,
  CAR_RUNNING_COST,
  CLIMB_TILES,
  CRUISE_ALTITUDE,
  DEFAULT_MODEL,
  LANDING_TILES,
  type Model,
  MODELS,
  PULL_AWAY_MS,
  RENAMED_MODELS,
  SHIP_CLEAR,
  SHIP_CLOSE,
  SHIP_HEAD,
  SHIP_PASS,
  SHIP_PULL_AWAY_MS,
  SHIP_TURN,
  TAKE_OFF_MS,
  TAXI_SPEED,
  TILE_H,
  TILE_W,
  TRAIN_ACCELERATION,
  VEHICLE_LENGTH,
} from "./constants";
import type { Transport, Vehicle } from "./types";

export type PathPoint = {
  // Position in tile coordinates
  x: number;
  y: number;
  // Unit vector of the direction of travel
  dx: number;
  dy: number;
};

type Moving = Pick<
  Vehicle,
  "kind" | "model" | "path" | "status" | "from" | "departAt" | "limit"
>;

// Trains, ships and planes go straight from one edge of a tile to the next,
// where road vehicles round the corner. A turn at every tile makes a
// diagonal line.
function cutsCorners(kind: Transport) {
  return kind !== "road";
}

export function modelOf(vehicle: { kind: Transport; model: string }): Model {
  const id = RENAMED_MODELS[vehicle.model] ?? vehicle.model;
  return (
    MODELS.find((model) => model.id === id) ??
    MODELS.find((model) => model.id === DEFAULT_MODEL[vehicle.kind])!
  );
}

// What a vehicle of this model costs to buy, carries, and costs to run per
// tile. For a train that depends on how many carriages it has.
export function priceOf(model: Model, cars: number) {
  return model.kind === "rail" ? model.cost + cars * CAR_COST : model.cost;
}
export function capacityOf(model: Model, cars: number) {
  return model.kind === "rail" ? model.capacity * cars : model.capacity;
}
export function runningCostOf(model: Model, cars: number) {
  return model.kind === "rail"
    ? model.runningCost + cars * CAR_RUNNING_COST
    : model.runningCost;
}

// A distance along a path counts tiles: 2.5 is halfway between the third
// tile and the fourth. That is not how far it is on the ground for a train,
// a ship or a plane, though. Where its path turns, a train cuts the corner
// of the tile on a diagonal piece of track, which is shorter than a tile is
// wide. Two turns one after the other, and so on, make a diagonal line.
const DIAGONAL = Math.SQRT1_2;

// A train is measured as the map shows it instead. The map looks down at
// the ground from a side, so the same piece of diagonal track is twice as
// long on the screen when it runs across the screen as when it runs up it.
// A train measured on the ground would get longer and shorter, and faster
// and slower, with every turn it takes. These are how long the two pieces
// look next to a tile of straight track, which looks the same both ways.
const ACROSS = TILE_W / Math.hypot(TILE_W, TILE_H);
const UP = TILE_H / Math.hypot(TILE_W, TILE_H);

// For the path of a train, a ship or a plane that turns somewhere: how far
// it is on the ground from the start of the path to where each of its tiles
// starts, and to the end of the path as the last entry. For a train that is
// how far it looks, not how far it is. Null for a path that never turns,
// where a tile is a tile.
const groundTables = new WeakMap<readonly number[], Float64Array | null>();
const seenTables = new WeakMap<readonly number[], Float64Array | null>();

function groundTable(path: readonly number[], seen = false) {
  const tables = seen ? seenTables : groundTables;
  let table = tables.get(path);
  if (table !== undefined) {
    return table;
  }
  table = null;
  const last = path.length - 1;
  for (let index = 1; index < last; index++) {
    if (path[index] - path[index - 1] !== path[index + 1] - path[index]) {
      table = new Float64Array(last + 2);
      break;
    }
  }
  if (table) {
    // Half of the first tile and half of the last one, and all of the
    // tiles between
    table[1] = 0.5;
    for (let index = 1; index < last; index++) {
      const before = path[index] - path[index - 1];
      const after = path[index + 1] - path[index];
      // A diagonal piece runs up the screen when x and y both grow along
      // it, or both shrink
      const diagonal = !seen
        ? DIAGONAL
        : before > 0 === after > 0
          ? UP
          : ACROSS;
      table[index + 1] = table[index] + (before !== after ? diagonal : 1);
    }
    table[last + 1] = table[last] + 0.5;
  }
  tables.set(path, table);
  return table;
}

type OnPath = Pick<Vehicle, "kind" | "path">;

// The table that a kind of vehicle is measured with
function tableOf(vehicle: OnPath) {
  return cutsCorners(vehicle.kind)
    ? groundTable(vehicle.path, vehicle.kind === "rail")
    : null;
}

// Where along the path tile `index` starts, and how much of the path it
// takes up: half a tile at both ends of the path
const startOf = (index: number) => (index === 0 ? 0 : index - 0.5);
const lengthOf = (index: number, last: number) =>
  index === 0 || index === last ? 0.5 : 1;

function toGround(table: Float64Array, distance: number) {
  const last = table.length - 2;
  if (distance <= 0) {
    return distance;
  }
  if (distance >= last) {
    return table[last + 1] + distance - last;
  }
  const index = Math.floor(distance + 0.5);
  return (
    table[index] +
    ((distance - startOf(index)) / lengthOf(index, last)) *
      (table[index + 1] - table[index])
  );
}

function fromGround(table: Float64Array, ground: number) {
  const last = table.length - 2;
  if (ground <= 0) {
    return ground;
  }
  if (ground >= table[last + 1]) {
    return last + ground - table[last + 1];
  }
  let low = 0;
  let high = last;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (table[middle] <= ground) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return (
    startOf(low) +
    ((ground - table[low]) / (table[low + 1] - table[low])) *
      lengthOf(low, last)
  );
}

// The distance along a vehicle's path that is `ground` tiles further on
// than `distance`, measured on the ground, or further back if `ground` is
// negative. Only for a road vehicle, and on a path without turns, is that
// the sum of the two. For a train it is measured as the map shows it.
export function along(vehicle: OnPath, distance: number, ground: number) {
  const table = tableOf(vehicle);
  return table
    ? fromGround(table, toGround(table, distance) + ground)
    : distance + ground;
}

// How far it is on the ground between two distances along a vehicle's path
export function groundBetween(vehicle: OnPath, from: number, to: number) {
  const table = tableOf(vehicle);
  return table ? toGround(table, to) - toGround(table, from) : to - from;
}

// A plane doesn't fly at one speed all the way. From standing at the start
// of its path it gathers speed at a steady rate; over the last tiles of its
// path it slows down at a steady rate, to the speed that it rolls at; and
// between the two it flies at the speed of its model, or as fast as it got
// if its path is too short for that. All in tiles on the ground from where
// it set off, and seconds since then.
function flightOf(vehicle: Moving) {
  const { speed } = modelOf(vehicle);
  const total = Math.max(
    0,
    groundBetween(vehicle, vehicle.from, vehicle.path.length - 1)
  );
  const slow = Math.min(speed, TAXI_SPEED);
  const brake = (speed * speed - slow * slow) / (2 * LANDING_TILES);
  // A plane that had to wait in the air sets off again at full speed
  const push = vehicle.from < 1 ? speed / (TAKE_OFF_MS / 1000) : 0;

  let top = speed;
  if (push > 0) {
    if ((speed * speed) / (2 * push) + LANDING_TILES > total) {
      top = Math.sqrt(
        brake > 0
          ? (2 * total + (slow * slow) / brake) / (1 / push + 1 / brake)
          : 2 * push * total
      );
      if (top < slow) {
        top = Math.sqrt(2 * push * total);
      }
    }
  } else if (total < LANDING_TILES) {
    top = Math.sqrt(slow * slow + 2 * brake * total);
  }
  const end = Math.min(slow, top);
  const upTo = push > 0 ? (top * top) / (2 * push) : 0;
  const upAt = push > 0 ? top / push : 0;
  const downFrom =
    brake > 0
      ? Math.max(upTo, total - (top * top - end * end) / (2 * brake))
      : total;
  const downAt = upAt + (top > 0 ? (downFrom - upTo) / top : 0);
  const endAt = downAt + (brake > 0 ? (top - end) / brake : 0);
  return { push, top, brake, end, total, upTo, upAt, downFrom, downAt, endAt };
}

// How many seconds a vehicle takes to get up to its speed from standing
// still. It gathers speed at a steady rate: a road vehicle of any model in
// the same time, and so does a ship, and a train at the same rate whichever
// engine pulls it.
function pullAwayOf(vehicle: Pick<Vehicle, "kind">, speed: number) {
  return vehicle.kind === "road"
    ? PULL_AWAY_MS / 1000
    : vehicle.kind === "water"
      ? SHIP_PULL_AWAY_MS / 1000
      : speed / TRAIN_ACCELERATION;
}

// How far a road vehicle, a train or a ship goes while it slows down from
// its full speed to a stop, in tiles on the ground
export function stoppingGround(vehicle: Pick<Vehicle, "kind" | "model">) {
  const { speed } = modelOf(vehicle);
  return (speed * pullAwayOf(vehicle, speed) * BRAKING) / 2;
}

// A road vehicle, a train or a ship doesn't go at one speed either. From
// standing at `from` it gathers speed at a steady rate, up to the speed of
// its model. It stops at `limit`, so it slows down before it gets there, at
// a steady rate as well, and if the two are close it never gets up to its
// speed in between. All in tiles on the ground from where it set off, and
// seconds since then.
function runOf(vehicle: Moving) {
  const { speed } = modelOf(vehicle);
  const push = speed / pullAwayOf(vehicle, speed);
  const brake = push / BRAKING;
  const total = Math.max(
    0,
    groundBetween(vehicle, vehicle.from, vehicle.limit)
  );
  const top = Math.min(speed, Math.sqrt((2 * total) / (1 / push + 1 / brake)));
  const upTo = (top * top) / (2 * push);
  const upAt = top / push;
  const downFrom = total - (top * top) / (2 * brake);
  const downAt = upAt + (top > 0 ? (downFrom - upTo) / top : 0);
  const endAt = downAt + top / brake;
  return { push, top, brake, total, upTo, upAt, downFrom, downAt, endAt };
}

// How far a vehicle gets in `seconds` from where it set off, in tiles on
// the ground, if it is given no more of its way than it has
function groundAfter(vehicle: Moving, seconds: number) {
  if (vehicle.kind !== "air") {
    const run = runOf(vehicle);
    if (seconds < run.upAt) {
      return (run.push * seconds * seconds) / 2;
    }
    if (seconds < run.downAt) {
      return run.upTo + run.top * (seconds - run.upAt);
    }
    if (seconds < run.endAt) {
      const since = seconds - run.downAt;
      return run.downFrom + run.top * since - (run.brake * since * since) / 2;
    }
    return run.total;
  }
  const flight = flightOf(vehicle);
  if (seconds < flight.upAt) {
    return (flight.push * seconds * seconds) / 2;
  }
  if (seconds < flight.downAt) {
    return flight.upTo + flight.top * (seconds - flight.upAt);
  }
  if (seconds < flight.endAt) {
    const since = seconds - flight.downAt;
    return (
      flight.downFrom + flight.top * since - (flight.brake * since * since) / 2
    );
  }
  return flight.total + flight.end * (seconds - flight.endAt);
}

// And how many seconds it takes to get that far
function secondsOver(vehicle: Moving, ground: number) {
  if (vehicle.kind !== "air") {
    const run = runOf(vehicle);
    if (ground < run.upTo) {
      return Math.sqrt((2 * ground) / run.push);
    }
    if (ground < run.downFrom) {
      return run.upAt + (ground - run.upTo) / run.top;
    }
    if (ground < run.total) {
      const left = run.top * run.top - 2 * run.brake * (ground - run.downFrom);
      return run.downAt + (run.top - Math.sqrt(Math.max(0, left))) / run.brake;
    }
    return run.endAt;
  }
  const flight = flightOf(vehicle);
  if (ground < flight.upTo) {
    return Math.sqrt((2 * ground) / flight.push);
  }
  if (ground < flight.downFrom) {
    return flight.upAt + (ground - flight.upTo) / flight.top;
  }
  if (ground < flight.total) {
    const left =
      flight.top * flight.top - 2 * flight.brake * (ground - flight.downFrom);
    return (
      flight.downAt + (flight.top - Math.sqrt(Math.max(0, left))) / flight.brake
    );
  }
  return (
    flight.endAt + (flight.end > 0 ? (ground - flight.total) / flight.end : 0)
  );
}

// How far along its path the front of a vehicle is at a given time, in
// tiles. It set off from `from` at `departAt`, and comes to a stop at
// `limit` until it is given more. Its speed is in tiles on the ground.
export function headDistance(vehicle: Moving, time: number) {
  if (vehicle.status !== "run") {
    return vehicle.limit;
  }
  const elapsed = Math.max(0, time - vehicle.departAt) / 1000;
  return Math.min(
    vehicle.limit,
    along(vehicle, vehicle.from, groundAfter(vehicle, elapsed))
  );
}

// When a vehicle gets to `distance` along its path, which is no further
// than its `limit`
export function timeAt(vehicle: Moving, distance: number) {
  return (
    vehicle.departAt +
    secondsOver(
      vehicle,
      Math.max(0, groundBetween(vehicle, vehicle.from, distance))
    ) *
      1000
  );
}

// When a vehicle starts to slow down for the end of what it may drive on.
// Given more of its way before then, it never slows down at all. A plane
// only slows down to land.
export function brakesAt(vehicle: Moving) {
  return vehicle.kind === "air"
    ? timeAt(vehicle, vehicle.limit)
    : vehicle.departAt + runOf(vehicle).downAt * 1000;
}

// For a vehicle that is given more of its way while it is slowing down:
// where and when it would have set off from standing still to be where it
// is at `time`, at the speed that it has left. It gathers speed again from
// there. Nothing for a vehicle that hasn't started to slow down, which just
// goes on.
export function carryOn(
  vehicle: Moving,
  time: number
): Pick<Vehicle, "from" | "departAt"> | null {
  if (vehicle.kind === "air" || vehicle.status !== "run") {
    return null;
  }
  const run = runOf(vehicle);
  const since = (time - vehicle.departAt) / 1000 - run.downAt;
  if (since <= 0 || run.top <= 0) {
    return null;
  }
  const speed = Math.max(0, run.top - run.brake * since);
  const gone = groundAfter(vehicle, (time - vehicle.departAt) / 1000);
  return {
    from: along(
      vehicle,
      vehicle.from,
      Math.max(0, gone - (speed * speed) / (2 * run.push))
    ),
    departAt: time - (speed / run.push) * 1000,
  };
}

// How far a vehicle reaches in front of and behind the point it is at. The
// carriages of a train trail behind its engine.
export function reachOf(vehicle: Pick<Vehicle, "kind" | "cars">) {
  const half = VEHICLE_LENGTH[vehicle.kind] / 2;
  return {
    front: half,
    back: vehicle.kind === "rail" ? vehicle.cars * CAR_GAP + half : half,
  };
}

// The first and the last tile of its path that a vehicle is on, as indexes
// into `path`
export function tilesUnder(
  vehicle: Moving & Pick<Vehicle, "cars">,
  time: number
) {
  const { front, back } = reachOf(vehicle);
  const distance = headDistance(vehicle, time);
  return {
    first: Math.max(0, Math.floor(along(vehicle, distance, -back) + 0.5)),
    last: Math.min(
      vehicle.path.length - 1,
      Math.floor(along(vehicle, distance, front) + 0.5)
    ),
  };
}

// A new vehicle waits inside its depot, out of sight, and so does every
// part of it that hasn't come out yet
export function isInside(vehicle: Pick<Vehicle, "leg">, distance: number) {
  return vehicle.leg < 0 && distance < 0.5;
}

// Point at `distance` tiles along a path of tiles. Vehicles go straight
// through tile centers and round the corners: inside a tile they follow a
// curve from the edge they entered by to the edge they leave by. With
// `diagonal`, they go straight from the one edge to the other instead.
export function pointOnPath(
  path: readonly number[],
  size: number,
  distance: number,
  out: PathPoint,
  diagonal = false
): PathPoint {
  const last = path.length - 1;
  const centerX = (index: number) => (path[index] % size) + 0.5;
  const centerY = (index: number) => Math.floor(path[index] / size) + 0.5;

  if (last <= 0) {
    out.x = path.length > 0 ? centerX(0) : 0;
    out.y = path.length > 0 ? centerY(0) : 0;
    out.dx = 1;
    out.dy = 0;
    return out;
  }

  const d = Math.max(0, Math.min(last, distance));

  if (d < 0.5 || d >= last - 0.5) {
    // First or last half-tile: a straight line from or to a tile center
    const a = d < 0.5 ? 0 : last - 1;
    const offset = d < 0.5 ? d : d - (last - 1);
    out.dx = centerX(a + 1) - centerX(a);
    out.dy = centerY(a + 1) - centerY(a);
    out.x = centerX(a) + out.dx * offset;
    out.y = centerY(a) + out.dy * offset;
    return out;
  }

  const index = Math.floor(d + 0.5);
  const u = d + 0.5 - index;
  const cx = centerX(index);
  const cy = centerY(index);
  const ax = (centerX(index - 1) + cx) / 2;
  const ay = (centerY(index - 1) + cy) / 2;
  const bx = (centerX(index + 1) + cx) / 2;
  const by = (centerY(index + 1) + cy) / 2;
  const v = 1 - u;

  if (diagonal) {
    const length = Math.hypot(bx - ax, by - ay) || 1;
    out.x = v * ax + u * bx;
    out.y = v * ay + u * by;
    out.dx = (bx - ax) / length;
    out.dy = (by - ay) / length;
    return out;
  }

  out.x = v * v * ax + 2 * u * v * cx + u * u * bx;
  out.y = v * v * ay + 2 * u * v * cy + u * u * by;

  const tx = 2 * v * (cx - ax) + 2 * u * (bx - cx);
  const ty = 2 * v * (cy - ay) + 2 * u * (by - cy);
  const length = Math.hypot(tx, ty) || 1;
  out.dx = tx / length;
  out.dy = ty / length;
  return out;
}

type Flying = Pick<Vehicle, "kind" | "leg" | "path">;

// How far up a plane is when it is `distance` along its path: from 0 on
// the ground to 1 when it is as high as it flies. It takes off from the
// runway that its path starts on, after the way out of its hangar if it is
// new, and lands on the one that its path ends on.
function climbAt(vehicle: Flying, distance: number) {
  if (vehicle.kind !== "air") {
    return 0;
  }
  const roll = AIRPORT_WIDTH - 1.5;
  const takeOff = (vehicle.leg < 0 ? 1 : 0) + roll;
  const touchDown = vehicle.path.length - 1 - roll;
  const climbed = Math.min(
    1,
    Math.min(distance - takeOff, touchDown - distance) / CLIMB_TILES
  );
  return climbed <= 0 ? 0 : climbed * climbed * (3 - 2 * climbed);
}

// The same in pixels above the ground
export function altitudeAt(vehicle: Flying, distance: number) {
  return CRUISE_ALTITUDE * climbAt(vehicle, distance);
}

// For a path that turns somewhere, the line that it draws for what cuts
// its corners: straight from the middle of one edge between two of its
// tiles to the next. Per corner of that line, which are where the entries of the
// path's ground table (`table`) are, its x and y, and the sums of x and y
// over all of the line up to there.
const cornerLines = new WeakMap<readonly number[], Float64Array>();

function cornerLine(
  path: readonly number[],
  size: number,
  table: Float64Array
) {
  let line = cornerLines.get(path);
  if (line !== undefined) {
    return line;
  }
  const last = path.length - 1;
  line = new Float64Array((last + 2) * 4);
  const x = (index: number) => (path[index] % size) + 0.5;
  const y = (index: number) => Math.floor(path[index] / size) + 0.5;
  for (let corner = 0; corner <= last + 1; corner++) {
    const a = Math.max(0, corner - 1);
    const b = Math.min(last, corner);
    const at = corner * 4;
    line[at] = (x(a) + x(b)) / 2;
    line[at + 1] = (y(a) + y(b)) / 2;
    if (corner > 0) {
      const length = table[corner] - table[corner - 1];
      line[at + 2] = line[at - 2] + (length * (line[at - 4] + line[at])) / 2;
      line[at + 3] =
        line[at - 1] + (length * (line[at - 3] + line[at + 1])) / 2;
    }
  }
  cornerLines.set(path, line);
  return line;
}

// The sums of x and y over that line, from its start to `ground` tiles
// along it
function sumAlong(
  table: Float64Array,
  line: Float64Array,
  ground: number,
  out: { x: number; y: number }
) {
  let low = 0;
  let high = table.length - 2;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (table[middle] <= ground) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  const at = low * 4;
  const length = table[low + 1] - table[low];
  const part = ground - table[low];
  const half = length > 0 ? (part * part) / (2 * length) : 0;
  out.x = line[at + 2] + part * line[at] + half * (line[at + 4] - line[at]);
  out.y =
    line[at + 3] + part * line[at + 1] + half * (line[at + 5] - line[at + 1]);
  return out;
}

const sumBehind = { x: 0, y: 0 };
const sumAhead = { x: 0, y: 0 };

// The middle of the stretch of that line from `turn` tiles before `ground`
// to as many after it. Along the line that is a curve, where the
// line has corners. Close to an end of the line the stretch is shorter,
// down to nothing, and the middle of it is on the line.
function roundedPoint(
  table: Float64Array,
  line: Float64Array,
  ground: number,
  turn: number,
  out: { x: number; y: number }
) {
  const end = table[table.length - 1];
  const at = Math.max(0, Math.min(end, ground));
  const reach = Math.max(1e-5, Math.min(turn, at, end - at));
  sumAlong(table, line, Math.max(0, at - reach), sumBehind);
  sumAlong(table, line, Math.min(end, at + reach), sumAhead);
  const length = Math.min(end, at + reach) - Math.max(0, at - reach);
  out.x = (sumAhead.x - sumBehind.x) / length;
  out.y = (sumAhead.y - sumBehind.y) / length;
  return out;
}

const behind = { x: 0, y: 0 };
const ahead = { x: 0, y: 0 };

// Where something that cuts the corners of its path is when it is
// `distance` along it, and the way it is heading. Its path is straight
// lines with corners between them, and it makes no corners: it follows the
// curve that rounds them off over `turn` tiles, and heads from where that
// curve was `lead` tiles ago to where it is as many further on, so that it
// also starts and ends a turn little by little.
function roundCorners(
  path: readonly number[],
  size: number,
  distance: number,
  turn: number,
  lead: number,
  out: PathPoint
) {
  const table = groundTable(path);
  if (!table) {
    return;
  }
  const line = cornerLine(path, size, table);
  const ground = toGround(table, distance);
  roundedPoint(table, line, ground, turn, out);
  roundedPoint(table, line, ground - lead, turn, behind);
  roundedPoint(table, line, ground + lead, turn, ahead);
  const length = Math.hypot(ahead.x - behind.x, ahead.y - behind.y);
  if (length > 0.01) {
    out.dx = (ahead.x - behind.x) / length;
    out.dy = (ahead.y - behind.y) / length;
  }
}

// Where a ship is when it is `distance` along its path, and the way it is
// heading. It sails straight across the corner of a tile where its path
// turns, which makes a diagonal line of a path that turns at every tile,
// and it comes about little by little where that line changes course.
export function shipPoint(
  path: readonly number[],
  size: number,
  distance: number,
  out: PathPoint
): PathPoint {
  pointOnPath(path, size, distance, out, true);
  roundCorners(path, size, distance, SHIP_TURN, SHIP_HEAD, out);
  return out;
}

// The ground that a plane is over when it is `distance` along its path, and
// the way it is heading. A plane flies no corners either. Planes keep to
// the right of the curve as well, by `AIR_LANE` tiles once they are up, so
// that two of them flying the same line in opposite ways pass side by side.
export function planePoint(
  vehicle: Flying,
  size: number,
  distance: number,
  out: PathPoint
): PathPoint {
  const { path } = vehicle;
  pointOnPath(path, size, distance, out, true);
  const climb = climbAt(vehicle, distance);
  if (climb <= 0) {
    return out;
  }
  roundCorners(path, size, distance, AIR_TURN, AIR_HEAD, out);
  const lane = AIR_LANE * climb;
  out.x -= out.dy * lane;
  out.y += out.dx * lane;
  return out;
}

const smooth = (value: number) => {
  const clamped = Math.max(0, Math.min(1, value));
  return clamped * clamped * (3 - 2 * clamped);
};

// Planes that would fly through each other don't: one of the two climbs
// over the other, the way planes are stacked above a busy airport. How
// much higher than usual each plane that has to flies at a given time, in
// pixels. Everyone works this out from where the planes are, like the rest
// of where vehicles are, so it is the same for everyone.
export function planeLifts(
  vehicles: ReadonlyMap<string, Vehicle>,
  size: number,
  time: number
) {
  const lifts = new Map<string, number>();
  const planes: {
    id: string;
    x: number;
    y: number;
    dx: number;
    dy: number;
    climb: number;
    lift: number;
  }[] = [];
  const point: PathPoint = { x: 0, y: 0, dx: 1, dy: 0 };
  for (const [id, vehicle] of vehicles) {
    if (vehicle.kind !== "air") {
      continue;
    }
    const head = headDistance(vehicle, time);
    const climb = climbAt(vehicle, head);
    if (climb > 0) {
      planePoint(vehicle, size, head, point);
      planes.push({ id, ...point, climb, lift: 0 });
    }
  }
  if (planes.length < 2) {
    return lifts;
  }

  // It is always the same one of two planes that climbs, and a plane that
  // climbs over one that has climbed itself goes higher still
  planes.sort((a, b) => (a.id < b.id ? -1 : 1));
  for (let index = 1; index < planes.length; index++) {
    const plane = planes[index];
    for (let below = 0; below < index; below++) {
      const other = planes[below];
      const distance = Math.hypot(plane.x - other.x, plane.y - other.y);
      if (distance >= AIR_CLEAR) {
        continue;
      }
      // Planes that meet head on are in their own lanes, which are apart
      // on a straight line but can cross where the two planes turn
      const sameWay = plane.dx * other.dx + plane.dy * other.dy;
      const close =
        smooth((AIR_CLEAR - distance) / (AIR_CLEAR - AIR_CLOSE)) *
        Math.max(
          smooth((sameWay + 0.95) / 0.2),
          smooth((2 * AIR_LANE - 0.2 - distance) / 0.5)
        ) *
        Math.min(plane.climb, other.climb);
      plane.lift = Math.max(plane.lift, close * (other.lift + AIR_STACK));
    }
    if (plane.lift > 0) {
      lifts.set(plane.id, plane.lift);
    }
  }
  return lifts;
}

// A ship that goes round a slower one on open water leaves its lane to do
// it, the way a plane climbs over another. How far to the right of its lane
// each ship that has to sails at a given time, in tiles. Everyone works
// this out from where the ships are too. `isOpen` tells where there is open
// water: closer to anything else a ship is back in its lane. And it doesn't
// leave it for a ship at a dock, which is about to turn around.
export function shipSwerves(
  vehicles: ReadonlyMap<string, Vehicle>,
  size: number,
  time: number,
  isOpen: (tile: number) => boolean
) {
  const swerves = new Map<string, number>();
  const ships: {
    id: string;
    path: readonly number[];
    head: number;
    speed: number;
    away: number;
    x: number;
    y: number;
    dx: number;
    dy: number;
    swerve: number;
  }[] = [];
  const point: PathPoint = { x: 0, y: 0, dx: 1, dy: 0 };
  for (const [id, vehicle] of vehicles) {
    if (vehicle.kind !== "water" || vehicle.status === "wreck") {
      continue;
    }
    const head = headDistance(vehicle, time);
    if (isInside(vehicle, head)) {
      continue;
    }
    const { path } = vehicle;
    // How far it is from where its path starts and ends, up to a tile
    const away = smooth(
      Math.min(head - (vehicle.leg < 0 ? 0.5 : 0), path.length - 1 - head)
    );
    shipPoint(path, size, head, point);
    const { speed } = modelOf(vehicle);
    ships.push({ id, path, head, speed, away, ...point, swerve: 0 });
  }
  if (ships.length < 2) {
    return swerves;
  }

  // It is always the quicker one of two ships that makes room, and one that
  // goes round a ship that is going round another itself goes wider still
  ships.sort((a, b) => a.speed - b.speed || (a.id < b.id ? -1 : 1));
  for (let index = 1; index < ships.length; index++) {
    const ship = ships[index];
    let room = 0;
    for (let slower = 0; slower < index; slower++) {
      const other = ships[slower];
      if (other.speed >= ship.speed) {
        continue;
      }
      const x = other.x - ship.x;
      const y = other.y - ship.y;
      // How far the two are from being in line. Seen from the one that
      // hasn't turned yet where their course bends, the other is off to
      // the side, so it is whichever of the two says the least.
      const beside = Math.min(
        Math.abs(y * ship.dx - x * ship.dy),
        Math.abs(y * other.dx - x * other.dy)
      );
      const ahead = Math.sqrt(Math.max(0, x * x + y * y - beside * beside));
      if (ahead >= SHIP_CLEAR || beside >= 0.8) {
        continue;
      }
      // Ships that meet are in their own lanes, and so are ships on two
      // courses side by side
      const sameWay = ship.dx * other.dx + ship.dy * other.dy;
      const close =
        smooth((SHIP_CLEAR - ahead) / (SHIP_CLEAR - SHIP_CLOSE)) *
        smooth((0.8 - beside) / 0.4) *
        smooth(sameWay / 0.6) *
        other.away;
      room = Math.max(room, close * (other.swerve + SHIP_PASS));
    }
    if (room <= 0) {
      continue;
    }
    const { path, head } = ship;
    const at = Math.min(path.length - 1, Math.floor(head));
    const next = Math.min(path.length - 1, at + 1);
    const part = head - at;
    ship.swerve =
      room *
      smooth(
        (isOpen(path[at]) ? 1 - part : 0) + (isOpen(path[next]) ? part : 0)
      );
    if (ship.swerve > 0) {
      swerves.set(ship.id, ship.swerve);
    }
  }
  return swerves;
}

// Where a vehicle is at a given time, in tile coordinates. For a plane in
// the air, that is where on the map it shows, which is further up the
// screen than the ground it is over. `lift` is how much higher than usual
// it flies, from `planeLifts`.
export function vehiclePoint(
  vehicle: Moving & Pick<Vehicle, "leg">,
  size: number,
  time: number,
  out: PathPoint,
  lift = 0
): PathPoint {
  const head = headDistance(vehicle, time);
  if (vehicle.kind === "water") {
    return shipPoint(vehicle.path, size, head, out);
  }
  if (vehicle.kind !== "air") {
    return pointOnPath(vehicle.path, size, head, out, vehicle.kind === "rail");
  }
  planePoint(vehicle, size, head, out);
  const up = (altitudeAt(vehicle, head) + lift) / TILE_H;
  out.x -= up;
  out.y -= up;
  return out;
}

// How far a point of the map is from a vehicle, in tiles. A train is as
// close as the closest of its carriages. `scratch` is overwritten. `lift`
// is as for `vehiclePoint`.
export function distanceToVehicle(
  vehicle: Moving & Pick<Vehicle, "cars" | "leg">,
  size: number,
  time: number,
  x: number,
  y: number,
  scratch: PathPoint,
  lift = 0
) {
  if (vehicle.kind !== "rail") {
    vehiclePoint(vehicle, size, time, scratch, lift);
    return Math.hypot(scratch.x - x, scratch.y - y);
  }
  const head = headDistance(vehicle, time);
  let nearest = Infinity;
  for (let car = 0; car <= vehicle.cars; car++) {
    pointOnPath(
      vehicle.path,
      size,
      Math.max(0, along(vehicle, head, -car * CAR_GAP)),
      scratch,
      true
    );
    nearest = Math.min(nearest, Math.hypot(scratch.x - x, scratch.y - y));
  }
  return nearest;
}
