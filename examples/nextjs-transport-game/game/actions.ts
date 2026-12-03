import { LiveMap, LiveObject } from "@liveblocks/client";
import { nanoid } from "nanoid";
import type { MapOptions } from "./climate";
import {
  type Clock,
  gameTime,
  type Speed,
  storedClock,
  withSpeed,
} from "./clock";
import {
  BRIDGE_MULTIPLIER,
  BUILDINGS,
  CLEAR_AREA_SIDE,
  COMPANIES,
  DEFAULT_CARS,
  DEFAULT_MODEL,
  MAP_GENERATOR,
  MAX_BRIDGE_TILES,
  MAX_VEHICLES_PER_COMPANY,
  MODELS,
  SIGNALS,
  STATS_PERIOD_MS,
  STATS_SAMPLES,
  STORAGE_VERSION,
  STREET_REMOVAL_COST,
  TRACK,
  TRANSPORT,
  TREE_CLEAR_COST,
} from "./constants";
import {
  cargoBetween,
  companyBalance,
  nothingToCarry,
  suggestStationName,
  tileDistance,
  trackCost,
} from "./economy";
import { airportOf, airportTiles, hangarOf } from "./air";
import { modelOf, priceOf } from "./motion";
import {
  bridgeTiles,
  EAST,
  findPath,
  findRailPath,
  findRoadPath,
  gridOf,
  isAlongX,
  isPlainTrack,
  isStraight,
  liveTrack,
  neighbor,
  type Network,
  NORTH,
  opposite,
  pieceBetween,
  PIECES,
  piecesAt,
  SIDES,
  sidesOf,
  sideToward,
  SOUTH,
  stubAt,
  WEST,
  withoutSide,
} from "./network";
import { advance, type SimulationMemory } from "./simulation";
import {
  groupStations,
  isPlatformEnd,
  type Station,
  type Stations,
} from "./stations";
import { servedStations, townStations, townStats, townSteps } from "./towns";
import type {
  ActionResult,
  BridgeData,
  DepotData,
  GroundTransport,
  LineKind,
  SignalKind,
  StationData,
  StatsSample,
  TrackKind,
  Transport,
  Vehicle,
  VehicleData,
} from "./types";
import {
  buildingTiles,
  isBlocked,
  nearestTown,
  WATER,
  type World,
} from "./world";

// Every change to the game goes through one of these functions. They take the
// root of Liveblocks Storage, so they can be called from `useMutation`.
type Root = LiveObject<Liveblocks["Storage"]>;

export function clockOf(root: Root): Clock {
  return storedClock({
    clock: root.get("clock"),
    pausedAt: root.get("pausedAt"),
    pausedFor: root.get("pausedFor"),
  });
}

// What time it is in the game, for the `now` that actions are given
export function timeOf(root: Root, wallTime: number) {
  return gameTime(clockOf(root), wallTime);
}

// Pauses the game for everyone, lets it run, or fast-forwards it. While it
// is paused the game clock stands still, so vehicles stop where they are, no
// cargo piles up and towns don't grow. Players can still build.
export function setSpeed(root: Root, speed: Speed, wallTime: number) {
  const clock = clockOf(root);
  const next = withSpeed(clock, speed, wallTime);
  if (next.speed !== clock.speed || !root.get("clock")) {
    root.set("clock", next);
  }
}

const MAX_TILES_PER_BUILD = 160;

const NO_WAY: Record<Transport, string> = {
  road: "No road connects these two stops",
  rail: "No railway connects these two stations",
  water: "These two docks aren't on the same stretch of water",
  air: "There is no way to fly between these two airports",
};

// Where a depot has to stand
const DEPOT_PLACE: Record<GroundTransport, string> = {
  road: "A garage is built on open land, right next to a road",
  rail: "An engine shed is built on open land, right next to a piece of your railway",
  water: "A shipyard is built on the shore, right next to the water",
};

// Where in Storage each kind of line is kept
const LAYER: Record<LineKind, "roads" | "rails" | "canals"> = {
  road: "roads",
  rail: "rails",
  canal: "canals",
};

// What is built on a tile, regardless of where that information comes from
// (live Storage inside a mutation, or an immutable snapshot when previewing)
export type TileView = {
  hasRoad: (tile: number) => boolean;
  hasRail: (tile: number) => boolean;
  // Water that the map came with, or a canal
  isWater: (tile: number) => boolean;
  stationKind: (tile: number) => Transport | null;
  stationOwner: (tile: number) => string | null;
  hasDepot: (tile: number) => boolean;
  hasSignal: (tile: number) => boolean;
  // The pieces of track on a railway tile: see `PIECES` in `network.ts`
  track: (tile: number) => number;
  // The bridge over a tile, or that has a ramp on it
  bridge: (tile: number) => BridgeData | undefined;
};

function fail(message: string): ActionResult {
  return { ok: false, message };
}

function liveView(root: Root, world: World): TileView {
  const { size } = world;
  const roads = root.get("roads");
  const rails = root.get("rails");
  const canals = root.get("canals");
  const stations = root.get("stations");
  const depots = root.get("depots");
  const signals = root.get("signals");
  const railPieces = root.get("railPieces");
  const bridges = root.get("bridges");
  const stored = (tile: number) =>
    rails.has(String(tile)) ? (railPieces.get(String(tile)) ?? 0) : 0;
  return {
    hasRoad: (tile) => world.townRoads[tile] === 1 || roads.has(String(tile)),
    hasRail: (tile) => rails.has(String(tile)),
    isWater: (tile) =>
      world.terrain[tile] === WATER || canals.has(String(tile)),
    stationKind: (tile) => stations.get(String(tile))?.get("kind") ?? null,
    stationOwner: (tile) => stations.get(String(tile))?.get("owner") ?? null,
    hasDepot: (tile) => depots.has(String(tile)),
    hasSignal: (tile) => signals.has(String(tile)),
    track: (tile) =>
      liveTrack(stored(tile), (side) => {
        const other = neighbor(size, tile, side);
        if (other < 0) {
          return false;
        }
        const depot = depots.get(String(other));
        const ramp = bridges.get(String(tile));
        return (
          (sidesOf(stored(other)) & opposite(side)) !== 0 ||
          (ramp?.kind === "rail" && ramp.low === opposite(side)) ||
          (depot?.kind === "rail" && depot.side === opposite(side))
        );
      }),
    bridge: (tile) => bridges.get(String(tile)) ?? world.townBridges.get(tile),
  };
}

// The same view, over the immutable snapshots that `useStorage` returns
export function snapshotView(
  network: Network,
  stations: ReadonlyMap<string, Pick<StationData, "kind" | "owner">>
): TileView {
  return {
    hasRoad: (tile) => network.road[tile] === 1,
    hasRail: (tile) => network.rail[tile] === 1,
    isWater: (tile) => network.water[tile] === 1,
    stationKind: (tile) => stations.get(String(tile))?.kind ?? null,
    stationOwner: (tile) => stations.get(String(tile))?.owner ?? null,
    hasDepot: (tile) => network.depots.has(tile),
    hasSignal: (tile) => network.signals.has(tile),
    track: (tile) => network.track[tile],
    bridge: (tile) => network.bridges.get(tile),
  };
}

// Whether a tile already has this kind of line. Where there is water, there
// is no canal left to dig.
function hasTrack(view: TileView, kind: LineKind, tile: number) {
  if (kind === "canal") {
    return view.isWater(tile);
  }
  return kind === "road" ? view.hasRoad(tile) : view.hasRail(tile);
}

function liveStations(root: Root, size: number): Stations {
  return groupStations(
    new Map(Object.entries(root.get("stations").toJSON())),
    size
  );
}

function liveBalance(root: Root, companyId: string) {
  const owned: { owner: string; earned: number }[] = [];
  for (const vehicle of root.get("vehicles").values()) {
    owned.push({ owner: vehicle.get("owner"), earned: vehicle.get("earned") });
  }
  return companyBalance(
    root.get("companies").get(companyId)?.toJSON(),
    owned,
    companyId
  );
}

function spend(root: Root, companyId: string, amount: number) {
  const company = root.get("companies").get(companyId);
  company?.set("spent", company.get("spent") + amount);
}

// Returns why a road, railway or canal can't go on a tile, or null if it
// can. Roads and railways cross water on bridges, and a canal can be dug
// under an existing road only where that road is already on a bridge.
export function trackProblem(
  world: World,
  view: TileView,
  kind: LineKind,
  tile: number
) {
  // Anything can go under a bridge, but only its own track up its ramps
  const bridge = view.bridge(tile);
  if (bridge?.low !== undefined && bridge.kind !== kind) {
    return "There's a bridge in the way";
  }
  if (
    kind !== "canal" &&
    view.isWater(tile) &&
    (bridge?.kind !== kind || bridge.low !== undefined)
  ) {
    return "Water is crossed with a bridge";
  }
  if (
    kind === "canal" &&
    view.hasRoad(tile) &&
    bridge?.kind !== "road"
  ) {
    return "Build a road bridge before digging a canal under a road";
  }
  if (hasTrack(view, kind, tile)) {
    return null;
  }
  if (isBlocked(world, tile)) {
    return "There's a building in the way";
  }
  if (view.hasDepot(tile)) {
    return "There's a depot in the way";
  }
  const station = view.stationKind(tile);
  if (station && station !== kind) {
    return "There's a station in the way";
  }
  return null;
}

// Joins the end of a line of track onto what is already on its last tile.
// The line comes onto the tile going `last` (a side), and went `before` on
// the tile before that: the two differ where it comes in diagonally. It
// joins the track that carries straight on from it. If there is none, it
// joins what turns off by half a right angle, to both sides if it can. It
// never joins anything at a right angle: trains couldn't take that. With
// nothing to join, the line just ends there.
function joinEnd(track: number, before: number, last: number) {
  const from = opposite(last);
  const sides = sidesOf(track) & ~from;
  const diagonal = before !== last;
  const ahead = [before];
  const turns = diagonal
    ? [last]
    : SIDES.filter((side) => side !== last && side !== from);
  for (const options of [ahead, turns]) {
    let joined = track;
    for (const side of options) {
      if (sides & side) {
        joined =
          (joined | pieceBetween(from, side)) & ~stubAt(from) & ~stubAt(side);
      }
    }
    if (joined !== track) {
      return joined;
    }
  }
  return sidesOf(track) & from ? track : track | stubAt(from);
}

// Railways only join up where they are built to. Laying a line of track
// puts a piece on every tile, from the tile before it to the one after it,
// and joins its two ends onto what is there. This is the track that each
// tile of the line ends up with.
function trackAlong(size: number, view: TileView, tiles: readonly number[]) {
  const laid = new Map<number, number>();
  const at = (tile: number) => laid.get(tile) ?? view.track(tile);
  const steps: number[] = [];
  for (let index = 1; index < tiles.length; index++) {
    steps.push(sideToward(size, tiles[index - 1], tiles[index]));
  }
  for (let index = 1; index < steps.length; index++) {
    const from = opposite(steps[index - 1]);
    const to = steps[index];
    laid.set(
      tiles[index],
      (at(tiles[index]) | pieceBetween(from, to)) & ~stubAt(from) & ~stubAt(to)
    );
  }
  const count = steps.length;
  if (count > 0) {
    // The first tile, as the end of the line when followed backwards
    laid.set(
      tiles[0],
      joinEnd(at(tiles[0]), opposite(steps[1] ?? steps[0]), opposite(steps[0]))
    );
    laid.set(
      tiles[count],
      joinEnd(
        at(tiles[count]),
        steps[count - 2] ?? steps[count - 1],
        steps[count - 1]
      )
    );
  }
  return laid;
}

// Whether a tile touches land on one of its four sides
function isByTheShore(size: number, view: TileView, tile: number) {
  return SIDES.some((side) => {
    const other = neighbor(size, tile, side);
    return other >= 0 && !view.isWater(other);
  });
}

export function stationProblem(
  world: World,
  view: TileView,
  kind: GroundTransport,
  tile: number
) {
  if (isBlocked(world, tile)) {
    return "There's a building in the way";
  }
  if (view.stationKind(tile)) {
    return "There's already a station here";
  }
  if (view.hasDepot(tile)) {
    return "There's a depot in the way";
  }
  if (view.bridge(tile)) {
    return "There's a bridge in the way";
  }
  if (kind === "water") {
    // Docks are the one thing that is built on the water
    if (!view.isWater(tile) || !isByTheShore(world.size, view, tile)) {
      return "Docks are built on the water, right by the shore";
    }
    return view.hasRoad(tile) || view.hasRail(tile)
      ? "There's a bridge in the way"
      : null;
  }
  if (view.isWater(tile)) {
    return "Stations can't be built on water";
  }
  if (kind === "road" ? view.hasRail(tile) : view.hasRoad(tile)) {
    return kind === "road"
      ? "There's a railway in the way"
      : "There's a road in the way";
  }
  if (kind === "rail" && view.hasSignal(tile)) {
    return "There's a signal in the way";
  }
  return null;
}

// What laying track or digging a canal over these tiles would cost,
// skipping the tiles that already have some. For a railway, also which
// tiles it joins up.
export function trackPlan(
  world: World,
  view: TileView,
  kind: LineKind,
  tiles: readonly number[]
) {
  let cost = 0;
  let problem: string | null = null;
  const missing: number[] = [];
  for (const tile of tiles) {
    problem = problem ?? trackProblem(world, view, kind, tile);
    if (!hasTrack(view, kind, tile)) {
      missing.push(tile);
      cost += trackCost(world, kind, tile, view.isWater(tile));
    }
  }
  const track =
    kind === "rail"
      ? trackAlong(world.size, view, tiles)
      : new Map<number, number>();
  for (const [tile, mask] of track) {
    if (view.stationKind(tile) === "rail" && !isStraight(sidesOf(mask))) {
      problem = problem ?? "Track only runs straight through a station";
    }
    const bridge = view.bridge(tile);
    const along =
      sidesOf(mask) & (bridge?.alongX ? EAST | WEST : NORTH | SOUTH);
    if (bridge?.kind === "rail" && bridge.low === undefined && along) {
      problem = problem ?? "A railway can't run along under its own bridge";
    }
    if (bridge?.low !== undefined && along !== sidesOf(mask)) {
      problem = problem ?? "Track only runs straight onto a bridge";
    }
  }
  return { cost, problem, missing, track };
}

export function stationCost(
  world: World,
  view: TileView,
  kind: GroundTransport,
  tile: number
) {
  const { stationCost } = TRANSPORT[kind];
  return kind === "water" || hasTrack(view, kind, tile)
    ? stationCost
    : stationCost + trackCost(world, kind, tile, false);
}

const EAST_WEST = [EAST, WEST];
const NORTH_SOUTH = [NORTH, SOUTH];

// What building a station over these tiles would cost. A road stop and a
// dock are one tile. A train station is a platform, as long as the line that
// was dragged: the tiles that are already part of the company's own station
// are skipped, so a platform can be made longer by dragging over it.
export function stationPlan(
  world: World,
  view: TileView,
  kind: GroundTransport,
  tiles: readonly number[],
  companyId: string | null
) {
  const { size } = world;
  let cost = 0;
  let problem: string | null = null;
  const build: number[] = [];
  for (const tile of tiles) {
    if (
      tiles.length > 1 &&
      view.stationKind(tile) === kind &&
      view.stationOwner(tile) === companyId
    ) {
      continue;
    }
    problem = problem ?? stationProblem(world, view, kind, tile);
    build.push(tile);
    cost += stationCost(world, view, kind, tile);
  }

  const track =
    kind === "rail" ? trackAlong(size, view, tiles) : new Map<number, number>();
  if (kind === "rail" && tiles.length === 1 && !view.hasRail(tiles[0])) {
    // A single new tile joins onto a platform of the company that ends
    // right next to it, which makes that platform longer
    for (const axis of [EAST_WEST, NORTH_SOUTH]) {
      const platforms = axis.filter((side) => {
        const other = neighbor(size, tiles[0], side);
        return (
          other >= 0 &&
          view.stationKind(other) === "rail" &&
          view.stationOwner(other) === companyId &&
          isStraight(sidesOf(view.track(other)) | opposite(side))
        );
      });
      if (platforms.length > 0) {
        const [first, second] = platforms;
        const line = [neighbor(size, tiles[0], first), tiles[0]];
        if (second !== undefined) {
          line.push(neighbor(size, tiles[0], second));
        }
        for (const [tile, mask] of trackAlong(size, view, line)) {
          track.set(tile, mask);
        }
        break;
      }
    }
  }
  if (kind === "rail") {
    for (const tile of tiles) {
      if (!isStraight(sidesOf(track.get(tile) ?? view.track(tile)))) {
        problem = problem ?? "A platform needs a straight piece of track";
      }
    }
  }
  return { cost, problem, build, track };
}

// The sides of a tile that a depot on it could let its vehicles out by:
// onto a road, a railway that isn't a station, or the water
export function depotSides(
  world: World,
  view: TileView,
  kind: GroundTransport,
  tile: number
) {
  return SIDES.filter((side) => {
    const other = neighbor(world.size, tile, side);
    if (other < 0) {
      return false;
    }
    if (kind === "road") {
      return view.hasRoad(other) && view.bridge(other)?.low === undefined;
    }
    if (kind === "rail") {
      return (
        view.hasRail(other) &&
        view.stationKind(other) === null &&
        !view.bridge(other)
      );
    }
    return view.isWater(other) && !view.hasRoad(other) && !view.hasRail(other);
  });
}

// The side that a new depot on `tile` would face: the first that it can,
// or the one that many further around for every time that the player has
// turned it. Null if there is nothing next to the tile for it to face.
export function depotFacing(
  world: World,
  view: TileView,
  kind: GroundTransport,
  tile: number,
  turns = 0
) {
  const sides = depotSides(world, view, kind, tile);
  return sides.length > 0 ? sides[turns % sides.length] : null;
}

export function depotProblem(
  world: World,
  view: TileView,
  kind: GroundTransport,
  tile: number
) {
  if (isBlocked(world, tile)) {
    return "There's a building in the way";
  }
  if (view.hasDepot(tile)) {
    return "There's already a depot here";
  }
  if (view.stationKind(tile)) {
    return "There's a station in the way";
  }
  if (view.bridge(tile)) {
    return "There's a bridge in the way";
  }
  if (view.isWater(tile) || view.hasRoad(tile) || view.hasRail(tile)) {
    return DEPOT_PLACE[kind];
  }
  return depotSides(world, view, kind, tile).length > 0
    ? null
    : DEPOT_PLACE[kind];
}

export function depotCost(world: World, kind: GroundTransport, tile: number) {
  return TRANSPORT[kind].depotCost + world.trees[tile] * TREE_CLEAR_COST;
}

// Signals stand beside plain track: a piece that runs to exactly two sides
export function signalProblem(view: TileView, tile: number) {
  if (!view.hasRail(tile)) {
    return "Signals stand beside a railway";
  }
  if (view.stationKind(tile)) {
    return "Signals can't stand in a station";
  }
  if (view.bridge(tile)) {
    return "Signals can't stand at a bridge";
  }
  return isPlainTrack(view.track(tile))
    ? null
    : "Signals stand beside plain track: not at a junction, and not at the end of a line";
}

// Founds a company the first time a player picks it. Later players who pick
// it take over what is already there.
export function ensureCompany(root: Root, companyId: string, now: number) {
  const companies = root.get("companies");
  const preset = COMPANIES.find((company) => company.id === companyId);
  if (preset && !companies.has(companyId)) {
    companies.set(
      companyId,
      new LiveObject({
        name: preset.name,
        color: preset.color,
        spent: 0,
        banked: 0,
        foundedAt: now,
      })
    );
  }
}

// The hidden cheat: free money
export function addMoney(root: Root, companyId: string, amount: number) {
  const company = root.get("companies").get(companyId);
  company?.set("banked", company.get("banked") + amount);
  return company !== undefined;
}

// What demolishing the building on this tile costs: more for bigger ones
function demolishCost(world: World, tile: number) {
  const house = world.houses[world.houseAt[tile]];
  return house ? BUILDINGS[house.variant].demolishCost : 0;
}

// Whether the bulldozer would take a town's street off this tile. A station
// or a railway on it goes first.
function hasLooseStreet(world: World, view: TileView, tile: number) {
  return (
    world.townRoads[tile] === 1 &&
    !view.hasRail(tile) &&
    view.stationKind(tile) === null
  );
}

// What clearing these tiles of what a town built on them would cost: its
// buildings and its streets. A building that covers several of the tiles is
// only paid for once.
export function clearingCost(
  world: World,
  view: TileView,
  tiles: readonly number[]
) {
  const buildings = new Set(tiles.map((tile) => world.houseAt[tile]));
  let cost = 0;
  for (const index of buildings) {
    cost +=
      index >= 0 ? BUILDINGS[world.houses[index].variant].demolishCost : 0;
  }
  for (const tile of tiles) {
    if (world.houseAt[tile] < 0 && hasLooseStreet(world, view, tile)) {
      cost += STREET_REMOVAL_COST;
    }
  }
  return cost;
}

// How fast a town grows depends on how many of its stations vehicles call
// at. A town keeps growing at the speed that was last saved for it, so when
// that number changes (a vehicle is bought or sold, loses its way, or comes
// back with undo), how far the town has grown until now is saved along with
// the new number, and it carries on from there. Every client does this when
// it sees the change: what they save is the same to within a few
// milliseconds of growth, so it doesn't matter whose write lands last.
// Returns whether anything was saved.
export function syncTownGrowth(root: Root, world: World, now: number) {
  const vehicles = [...root.get("vehicles").values()].map((vehicle) => ({
    stops: vehicle.get("stops"),
    status: vehicle.get("status"),
  }));
  const counts = townStations(
    world,
    servedStations(vehicles, liveStations(root, world.size))
  );
  const towns = root.get("towns");
  let changed = false;
  for (const { id } of world.towns) {
    const saved = towns.get(String(id));
    if ((saved?.stations ?? 0) !== counts[id]) {
      towns.set(String(id), {
        steps: townSteps(world, id, saved, now),
        at: now,
        stations: counts[id],
      });
      changed = true;
    }
  }
  return changed;
}

function layTrack(root: Root, track: ReadonlyMap<number, number>) {
  const railPieces = root.get("railPieces");
  for (const [tile, mask] of track) {
    if (railPieces.get(String(tile)) !== mask) {
      railPieces.set(String(tile), mask);
    }
  }
}

export function buildTrack(
  root: Root,
  world: World,
  companyId: string,
  kind: LineKind,
  tiles: number[]
): ActionResult {
  if (!root.get("companies").has(companyId)) {
    return fail("Your company isn't ready yet");
  }
  if (tiles.length > MAX_TILES_PER_BUILD) {
    return fail("That's too long to build in one go");
  }

  const { cost, problem, missing, track } = trackPlan(
    world,
    liveView(root, world),
    kind,
    tiles
  );
  if (problem) {
    return fail(problem);
  }
  const tracks = root.get(LAYER[kind]);
  // Joining tracks up changes where trains can go: only on your own
  if (
    kind === "rail" &&
    [...track.keys()].some(
      (tile) => (tracks.get(String(tile)) ?? companyId) !== companyId
    )
  ) {
    return fail("That railway belongs to another company");
  }
  if (cost > liveBalance(root, companyId)) {
    return fail("Not enough money");
  }

  for (const tile of missing) {
    tracks.set(String(tile), companyId);
  }
  layTrack(root, track);
  if (kind === "rail") {
    joinDoors(root, world, companyId, track.keys());
    // A town lays no street across a railway, so that none shows up on one
    // that is already there. A street that a railway is laid across stays
    // as a crossing: the road under the railway is the company's from then
    // on.
    const roads = root.get("roads");
    for (const tile of missing) {
      if (world.townRoads[tile] === 1 && !roads.has(String(tile))) {
        roads.set(String(tile), companyId);
      }
    }
  }
  spend(root, companyId, cost);
  return { ok: true, cost };
}

// The ramp of a bridge and the doors of an engine shed have one way onto
// them, so nothing has to be dragged there: track that is laid on the tile
// in front of one joins it, whichever of the two was built first.
function joinDoors(
  root: Root,
  world: World,
  companyId: string,
  tiles: Iterable<number>
) {
  const bridges = root.get("bridges");
  const depots = root.get("depots");
  for (const tile of tiles) {
    for (const side of SIDES) {
      const other = neighbor(world.size, tile, side);
      const bridge = bridges.get(String(other));
      if (
        bridge?.kind === "rail" &&
        bridge.owner === companyId &&
        bridge.low === opposite(side)
      ) {
        joinRamp(root, world, companyId, other, bridge.low);
      }
      const depot = depots.get(String(other));
      if (
        depot?.kind === "rail" &&
        depot.owner === companyId &&
        depot.side === opposite(side)
      ) {
        joinShed(root, world, other, "rail", depot.side);
      }
    }
  }
}

// Lays the track from the foot of a ramp, on its `low` side, onto the
// company's railway there
function joinRamp(
  root: Root,
  world: World,
  companyId: string,
  tile: number,
  low: number
) {
  const foot = neighbor(world.size, tile, low);
  if (foot >= 0 && root.get("rails").get(String(foot)) === companyId) {
    const before = liveView(root, world).track(foot) & ~stubAt(opposite(low));
    const joined = joinEnd(before, low, low);
    if (piecesAt(joined, opposite(low))) {
      layTrack(root, new Map([[foot, joined]]));
    }
  }
}

// Why a tile can't be part of a bridge, or null if it can. `tiles` is the
// whole bridge, in a straight line: its first and last tile are the ramps,
// which stand on open land or on a straight piece of the company's own
// track. The tiles between can have anything under them but buildings,
// stations and depots.
export function bridgeProblem(
  world: World,
  view: TileView,
  kind: TrackKind,
  tiles: readonly number[],
  index: number
) {
  const tile = tiles[index];
  const last = tiles.length - 1;
  const step = tiles[1] - tiles[0];
  const axis = Math.abs(step) === 1 ? EAST | WEST : NORTH | SOUTH;
  if (isBlocked(world, tile)) {
    return "There's a building in the way";
  }
  if (view.hasDepot(tile)) {
    return "There's a depot in the way";
  }
  if (view.stationKind(tile)) {
    return "There's a station in the way";
  }
  if (view.bridge(tile)) {
    return "There's already a bridge here";
  }
  if (view.hasSignal(tile)) {
    return "There's a signal in the way";
  }
  const track = sidesOf(view.track(tile));
  if (index > 0 && index < last) {
    return kind === "rail" && track & axis
      ? "A railway can't run along under its own bridge"
      : null;
  }
  if (view.isWater(tile)) {
    return "A bridge starts and ends on land";
  }
  if (kind === "road" ? view.hasRail(tile) : view.hasRoad(tile)) {
    return kind === "road"
      ? "There's a railway in the way"
      : "There's a road in the way";
  }
  if (kind === "road" && world.townRoads[tile]) {
    return "A bridge can't start in a town's street";
  }
  return track & ~axis
    ? "A bridge starts from a straight piece of track"
    : null;
}

// What a bridge over these tiles would cost, and why it can't be built, if
// it can't
export function bridgePlan(
  world: World,
  view: TileView,
  kind: TrackKind,
  tiles: readonly number[]
) {
  let problem: string | null =
    tiles.length < 3
      ? "Drag from where the bridge starts to where it ends: it needs a ramp at both ends"
      : tiles.length > MAX_BRIDGE_TILES
        ? "That's too long for a bridge"
        : null;
  let cost = 0;
  tiles.forEach((tile, index) => {
    if (tiles.length >= 3) {
      problem = problem ?? bridgeProblem(world, view, kind, tiles, index);
    }
    cost +=
      TRACK[kind].cost * BRIDGE_MULTIPLIER +
      (view.isWater(tile) ? 0 : world.trees[tile] * TREE_CLEAR_COST);
  });
  return { cost, problem };
}

// Builds a bridge for a road or a railway over a straight line of tiles.
// Its ramps are a piece of that road or railway, and join what they touch.
export function buildBridge(
  root: Root,
  world: World,
  companyId: string,
  kind: TrackKind,
  tiles: number[]
): ActionResult {
  if (!root.get("companies").has(companyId)) {
    return fail("Your company isn't ready yet");
  }
  const { size } = world;
  const { cost, problem } = bridgePlan(
    world,
    liveView(root, world),
    kind,
    tiles
  );
  if (problem) {
    return fail(problem);
  }
  const tracks = root.get(LAYER[kind]);
  const ramps = [tiles[0], tiles[tiles.length - 1]];
  if (
    ramps.some((tile) => (tracks.get(String(tile)) ?? companyId) !== companyId)
  ) {
    return fail(
      kind === "rail"
        ? "That railway belongs to another company"
        : "That road belongs to another company"
    );
  }
  if (cost > liveBalance(root, companyId)) {
    return fail("Not enough money");
  }

  const alongX = Math.abs(tiles[1] - tiles[0]) === 1;
  const lows = [
    sideToward(size, tiles[1], tiles[0]),
    sideToward(size, tiles[tiles.length - 2], tiles[tiles.length - 1]),
  ];
  const bridges = root.get("bridges");
  tiles.forEach((tile, index) => {
    const low =
      index === 0 ? lows[0] : index === tiles.length - 1 ? lows[1] : undefined;
    bridges.set(
      String(tile),
      low === undefined
        ? { owner: companyId, kind, alongX }
        : { owner: companyId, kind, alongX, low }
    );
  });
  ramps.forEach((tile, index) => {
    tracks.set(String(tile), companyId);
    if (kind !== "rail") {
      return;
    }
    const low = lows[index];
    layTrack(root, new Map([[tile, pieceBetween(low, opposite(low))]]));
    joinRamp(root, world, companyId, tile, low);
  });
  spend(root, companyId, cost);
  return { ok: true, cost };
}

export function buildStation(
  root: Root,
  world: World,
  companyId: string,
  kind: GroundTransport,
  tiles: number[],
  now: number
): ActionResult {
  if (!root.get("companies").has(companyId)) {
    return fail("Your company isn't ready yet");
  }
  if (tiles.length > MAX_TILES_PER_BUILD) {
    return fail("That's too long to build in one go");
  }

  const { size } = world;
  const view = liveView(root, world);
  const { cost, problem, build, track } = stationPlan(
    world,
    view,
    kind,
    tiles,
    companyId
  );
  if (problem) {
    return fail(problem);
  }
  if (build.length === 0) {
    return fail("There's already a station here");
  }
  if (
    kind === "rail" &&
    [...track.keys(), ...build].some(
      (tile) => (root.get("rails").get(String(tile)) ?? companyId) !== companyId
    )
  ) {
    return fail("That railway belongs to another company");
  }
  if (cost > liveBalance(root, companyId)) {
    return fail("Not enough money");
  }

  // More tiles next to a station of the same company make that station
  // bigger: they go by its name
  const stations = root.get("stations");
  let name: string | undefined;
  const taken = new Set<string>();
  for (const station of stations.values()) {
    taken.add(station.get("name"));
  }
  for (const tile of build) {
    for (const side of SIDES) {
      const other = stations.get(String(neighbor(size, tile, side)));
      if (other?.get("owner") === companyId && other.get("kind") === kind) {
        name = name ?? other.get("name");
      }
    }
  }
  const isNew = name === undefined;
  name = name ?? suggestStationName(world, build[0], taken, kind === "water");

  for (const tile of build) {
    // A station is also a piece of track, so vehicles can drive through it
    const key = String(tile);
    if (kind !== "water" && !hasTrack(view, kind, tile)) {
      root.get(LAYER[kind]).set(key, companyId);
    }
    stations.set(
      key,
      new LiveObject<StationData>({
        owner: companyId,
        kind,
        name,
        builtAt: now,
        stock: {},
      })
    );
  }
  layTrack(root, track);
  spend(root, companyId, cost);
  return { ok: true, cost, message: isNew ? name : undefined };
}

// Why a tile can't be part of an airport, or null if it can: an airport
// stands on open land
export function airportProblem(world: World, view: TileView, tile: number) {
  if (isBlocked(world, tile)) {
    return "There's a building in the way";
  }
  if (view.stationKind(tile)) {
    return "There's a station in the way";
  }
  if (view.hasDepot(tile)) {
    return "There's a depot in the way";
  }
  if (view.bridge(tile)) {
    return "There's a bridge in the way";
  }
  if (view.isWater(tile)) {
    return "An airport can't be built on water";
  }
  if (view.hasRoad(tile)) {
    return "There's a road in the way";
  }
  if (view.hasRail(tile)) {
    return "There's a railway in the way";
  }
  // Two airports side by side would be one station
  return SIDES.some(
    (side) => view.stationKind(neighbor(world.size, tile, side)) === "air"
  )
    ? "That's too close to another airport"
    : null;
}

// The airport that would be built with the pointer on `anchor`, turned
// `turns` quarter turns: its tiles, what it would cost, and why it can't be
// built, if it can't
export function airportPlan(
  world: World,
  view: TileView,
  anchor: number,
  turns = 0
) {
  const tiles = airportTiles(world.size, anchor, turns);
  let problem: string | null =
    tiles.length === 0 ? "That's too close to the edge of the map" : null;
  let cost = TRANSPORT.air.stationCost;
  for (const tile of tiles) {
    problem = problem ?? airportProblem(world, view, tile);
    cost += world.trees[tile] * TREE_CLEAR_COST;
  }
  return { tiles, cost, problem };
}

// Builds an airport: a station of seven tiles, and its hangar on the
// eighth, which is the depot that planes are bought at. The hangar opens
// onto the end of the runway.
export function buildAirport(
  root: Root,
  world: World,
  companyId: string,
  anchor: number,
  now: number,
  turns = 0
): ActionResult {
  if (!root.get("companies").has(companyId)) {
    return fail("Your company isn't ready yet");
  }
  const { tiles, cost, problem } = airportPlan(
    world,
    liveView(root, world),
    anchor,
    turns
  );
  if (problem) {
    return fail(problem);
  }
  if (cost > liveBalance(root, companyId)) {
    return fail("Not enough money");
  }

  const stations = root.get("stations");
  const taken = new Set<string>();
  for (const station of stations.values()) {
    taken.add(station.get("name"));
  }
  const { size } = world;
  const town = nearestTown(world, tiles[0] % size, Math.floor(tiles[0] / size));
  const airport = `${town?.name ?? "Island"} Airport`;
  const name = taken.has(airport)
    ? suggestStationName(world, tiles[0], taken, false)
    : airport;

  const hangar = hangarOf(tiles);
  for (const tile of tiles) {
    if (tile === hangar) {
      root.get("depots").set(String(tile), {
        owner: companyId,
        kind: "air",
        side: sideToward(size, hangar, tiles[tiles.length - 1]),
        builtAt: now,
      });
      continue;
    }
    stations.set(
      String(tile),
      new LiveObject<StationData>({
        owner: companyId,
        kind: "air",
        name,
        builtAt: now,
        stock: {},
      })
    );
  }
  spend(root, companyId, cost);
  return { ok: true, cost, message: name };
}

// Lays the track from the doors of an engine shed onto the railway it
// faces: straight on if that is where the railway goes, and with a branch
// to both sides of a line that runs past
function joinShed(
  root: Root,
  world: World,
  tile: number,
  kind: GroundTransport,
  side: number
) {
  const exit = neighbor(world.size, tile, side);
  if (kind === "rail" && exit >= 0 && root.get("rails").has(String(exit))) {
    const track = liveView(root, world).track(exit) & ~stubAt(opposite(side));
    layTrack(root, new Map([[exit, joinEnd(track, side, side)]]));
  }
}

// Takes that track away again
function leaveShed(
  root: Root,
  size: number,
  tile: number,
  depot: Pick<DepotData, "kind" | "side">
) {
  const exit = String(neighbor(size, tile, depot.side));
  const railPieces = root.get("railPieces");
  const track = railPieces.get(exit);
  if (depot.kind === "rail" && track !== undefined) {
    railPieces.set(exit, withoutSide(track, opposite(depot.side)));
  }
}

// Builds a depot, facing the first road, railway or water around it. Using
// the tool on a depot again turns it to face the next one.
export function buildDepot(
  root: Root,
  world: World,
  companyId: string,
  kind: GroundTransport,
  tile: number,
  now: number,
  turns = 0
): ActionResult {
  if (!root.get("companies").has(companyId)) {
    return fail("Your company isn't ready yet");
  }
  const key = String(tile);
  const depots = root.get("depots");
  const view = liveView(root, world);
  const sides = depotSides(world, view, kind, tile).filter(
    (side) =>
      kind !== "rail" ||
      root.get("rails").get(String(neighbor(world.size, tile, side))) ===
        companyId
  );

  const existing = depots.get(key);
  if (existing) {
    if (existing.owner !== companyId || existing.kind !== kind) {
      return fail("There's already a depot here");
    }
    const next = sides[(sides.indexOf(existing.side) + 1) % sides.length];
    if (next === undefined || next === existing.side) {
      return fail("There's nowhere else for it to face");
    }
    leaveShed(root, world.size, tile, existing);
    depots.set(key, { ...existing, side: next });
    joinShed(root, world, tile, kind, next);
    return { ok: true, cost: 0 };
  }

  const problem = depotProblem(world, view, kind, tile);
  if (problem || sides.length === 0) {
    return fail(problem ?? DEPOT_PLACE[kind]);
  }
  const cost = depotCost(world, kind, tile);
  if (cost > liveBalance(root, companyId)) {
    return fail("Not enough money");
  }
  const side = sides[turns % sides.length];
  depots.set(key, { owner: companyId, kind, side, builtAt: now });
  joinShed(root, world, tile, kind, side);
  spend(root, companyId, cost);
  return { ok: true, cost };
}

// Puts a signal beside a piece of track. Using the same tool on it again
// turns it to face the other way, and another signal tool changes what kind
// of signal it is.
export function buildSignal(
  root: Root,
  world: World,
  companyId: string,
  kind: SignalKind,
  tile: number
): ActionResult {
  if (!root.get("companies").has(companyId)) {
    return fail("Your company isn't ready yet");
  }
  const key = String(tile);
  const view = liveView(root, world);
  const problem = signalProblem(view, tile);
  if (problem) {
    return fail(problem);
  }
  if (root.get("rails").get(key) !== companyId) {
    return fail("That railway belongs to another company");
  }

  const signals = root.get("signals");
  const [first, second] = SIDES.filter(
    (side) => sidesOf(view.track(tile)) & side
  );
  const existing = signals.get(key);
  if (existing?.kind === kind) {
    // Clicking a signal again changes which way it faces: the one way, the
    // other and, for a block signal, both
    const ways =
      kind === "block" ? [first | second, first, second] : [first, second];
    signals.set(key, {
      ...existing,
      side: ways[(ways.indexOf(existing.side) + 1) % ways.length],
    });
    return { ok: true, cost: 0 };
  }

  const { cost } = SIGNALS[kind];
  if (cost > liveBalance(root, companyId)) {
    return fail("Not enough money");
  }
  // Another kind of signal takes the place of the one that is there, and
  // faces the way that one did. A new block signal faces both ways.
  const faced = existing ? existing.side & (first | second) : 0;
  signals.set(key, {
    owner: companyId,
    kind,
    side:
      faced === first || faced === second
        ? faced
        : kind === "block" && !existing
          ? first | second
          : first,
  });
  spend(root, companyId, cost);
  return { ok: true, cost };
}

// Takes a signal away, and leaves the track that it stands beside
export function removeSignal(
  root: Root,
  companyId: string,
  tile: number
): ActionResult {
  const key = String(tile);
  const signals = root.get("signals");
  if (!signals.has(key)) {
    return fail("There is no signal here");
  }
  if (root.get("rails").get(key) !== companyId) {
    return fail("That signal belongs to another company");
  }
  signals.delete(key);
  return { ok: true, cost: 0 };
}

// Sells a vehicle: the company keeps what it earned, and gets half of its
// price back
function sellOff(root: Root, vehicleId: string) {
  const vehicles = root.get("vehicles");
  const vehicle = vehicles.get(vehicleId);
  const company = vehicle
    ? root.get("companies").get(vehicle.get("owner"))
    : undefined;
  if (!vehicle || !company) {
    return 0;
  }
  const refund =
    vehicle.get("status") === "wreck"
      ? 0
      : Math.round(priceOf(modelOf(vehicle.toJSON()), vehicle.get("cars")) / 2);
  company.update({
    banked: company.get("banked") + vehicle.get("earned"),
    spent: company.get("spent") - refund,
  });
  vehicles.delete(vehicleId);
  return refund;
}

// Takes a tile of railway away, along with its signal, and with what
// joined the tiles around it onto it. The track on a ramp stays as it is:
// it can only run straight up the ramp, and joins what is laid at its foot
// next.
function removeRail(root: Root, size: number, tile: number) {
  const key = String(tile);
  const railPieces = root.get("railPieces");
  const bridges = root.get("bridges");
  root.get("rails").delete(key);
  root.get("signals").delete(key);
  railPieces.delete(key);
  for (const side of SIDES) {
    const other = String(neighbor(size, tile, side));
    const track = railPieces.get(other) ?? 0;
    if (
      sidesOf(track) & opposite(side) &&
      bridges.get(other)?.low === undefined
    ) {
      railPieces.set(other, withoutSide(track, opposite(side)));
    }
  }
}

// Clears the given tiles: the company's own stations, depots, signals,
// tracks and canals are removed for free, and a town's buildings and
// streets for a price. On one tile, one thing is removed at a time: a
// signal or a station first, then the track it was on, and a bridge before
// the canal under it. On more than one, everything of the company's goes.
// With `own`, what a town built is left alone, so nothing costs money,
// except a town road when `removeTownRoad` is set. With `prefer`, a road,
// railway or canal of that kind goes before another.
export function bulldoze(
  root: Root,
  world: World,
  companyId: string,
  tiles: number[],
  {
    own = false,
    prefer,
    removeTownRoad = false,
  }: { own?: boolean; prefer?: Transport; removeTownRoad?: boolean } = {}
): ActionResult {
  const { size } = world;
  const roads = root.get("roads");
  const rails = root.get("rails");
  const canals = root.get("canals");
  const stations = root.get("stations");
  const depots = root.get("depots");
  const signals = root.get("signals");
  const vehicles = root.get("vehicles");
  const demolished = root.get("demolished");
  const bridges = root.get("bridges");
  const company = root.get("companies").get(companyId);
  if (!company) {
    return fail("Your company isn't ready yet");
  }
  const balance = liveBalance(root, companyId);
  const view = liveView(root, world);

  let removed = 0;
  let cost = 0;
  let problem = own
    ? "Nothing of yours to remove here"
    : "Nothing to remove here";
  const layers = { rail: rails, road: roads, water: canals, air: null };

  // Takes one thing off a tile, and says whether it did. What a town built
  // only goes when `townToo`.
  const clearTile = (tile: number, townToo: boolean) => {
    const key = String(tile);
    const station = stations.get(key);
    const depot = depots.get(key);
    const bridge = bridges.get(key);

    if (!townToo && (world.houseAt[tile] >= 0 || world.industryAt[tile] >= 0)) {
      return false;
    }
    if (bridge) {
      if (bridge.owner !== companyId) {
        problem = "That belongs to another company";
        return false;
      }
      // All of the bridge goes, with the track on its ramps
      const all = bridgeTiles(size, (at) => bridges.get(String(at)), tile);
      for (const each of all) {
        const ramp = bridges.get(String(each))?.low !== undefined;
        bridges.delete(String(each));
        if (ramp && bridge.kind === "rail") {
          removeRail(root, size, each);
        } else if (ramp) {
          roads.delete(String(each));
        }
      }
      removed++;
      return true;
    }
    if (world.houseAt[tile] >= 0) {
      // All of the building goes, also when it covers more tiles than this
      const house = world.houses[world.houseAt[tile]];
      const covered = buildingTiles(
        size,
        house.y * size + house.x,
        house.variant
      );
      if (covered.some((other) => demolished.has(String(other)))) {
        return false;
      }
      const price = demolishCost(world, tile);
      if (cost + price > balance) {
        problem = "Not enough money";
        return false;
      }
      for (const other of covered) {
        demolished.set(String(other), companyId);
      }
      cost += price;
      removed++;
      return true;
    } else if (world.industryAt[tile] >= 0) {
      problem = "Industries can't be demolished";
    } else if (signals.has(key) && rails.get(key) === companyId) {
      signals.delete(key);
      removed++;
      return true;
    } else if (station?.get("kind") === "air" || depot?.kind === "air") {
      if ((station?.get("owner") ?? depot?.owner) !== companyId) {
        problem = "That belongs to another company";
        return false;
      }
      // All of an airport goes, with its hangar, and the planes that were
      // flying to it or waiting inside are sold
      const airport = liveStations(root, size).at(
        depot ? neighbor(size, tile, depot.side) : tile
      );
      const layout = airport ? airportOf(size, airport.tiles) : null;
      const hangar = layout ? hangarOf(layout.tiles) : tile;
      const keys = new Set(airport?.tiles.map(String));
      for (const [id, vehicle] of [...vehicles.entries()]) {
        if (
          vehicle.get("stops").some((stop) => keys.has(stop)) ||
          (vehicle.get("leg") < 0 &&
            vehicle.get("limit") === 0 &&
            vehicle.get("path")[0] === hangar)
        ) {
          sellOff(root, id);
        }
      }
      for (const key of keys) {
        stations.delete(key);
      }
      depots.delete(String(hangar));
      removed++;
      return true;
    } else if (station) {
      if (station.get("owner") !== companyId) {
        problem = "That belongs to another company";
        return false;
      }
      // Vehicles that were sent to this tile go to what is left of the
      // station. When this was all of it, they have nowhere to go, and are
      // sold.
      const rest =
        liveStations(root, size)
          .at(tile)
          ?.tiles.filter((other) => other !== tile) ?? [];
      const heir =
        rest.find((other) => tileDistance(world, other, tile) === 1) ?? rest[0];
      for (const [id, vehicle] of [...vehicles.entries()]) {
        const stops = vehicle.get("stops");
        if (!stops.includes(key)) {
          continue;
        }
        if (heir === undefined) {
          sellOff(root, id);
        } else {
          vehicle.set(
            "stops",
            stops.map((stop) => (stop === key ? String(heir) : stop))
          );
        }
      }
      stations.delete(key);
      removed++;
      return true;
    } else if (depot) {
      if (depot.owner !== companyId) {
        problem = "That belongs to another company";
        return false;
      }
      // Vehicles that hadn't left it yet are sold along with it
      for (const [id, vehicle] of [...vehicles.entries()]) {
        if (
          vehicle.get("leg") < 0 &&
          vehicle.get("limit") === 0 &&
          vehicle.get("path")[0] === tile
        ) {
          sellOff(root, id);
        }
      }
      leaveShed(root, size, tile, depot);
      depots.delete(key);
      removed++;
      return true;
    } else if (
      (townToo || removeTownRoad) &&
      hasLooseStreet(world, view, tile) &&
      (roads.get(key) ?? companyId) === companyId
    ) {
      if (cost + STREET_REMOVAL_COST > balance) {
        problem = "Not enough money";
        return false;
      }
      // The town doesn't lay a street here again. A road that the company
      // had there before the town grew over it goes as well.
      demolished.set(key, companyId);
      roads.delete(key);
      cost += STREET_REMOVAL_COST;
      removed++;
      return true;
    } else {
      const preferred = prefer ? layers[prefer] : null;
      const mine = [
        ...(preferred ? [preferred] : []),
        rails,
        roads,
        canals,
      ].find((layer) => layer.get(key) === companyId);
      if (mine === rails) {
        removeRail(root, size, tile);
        removed++;
        return true;
      } else if (mine) {
        mine.delete(key);
        removed++;
        return true;
      } else if (rails.has(key) || roads.has(key) || canals.has(key)) {
        problem = "That belongs to another company";
      }
    }
    return false;
  };

  // A click takes one thing off its tile. A dragged area is cleared of all
  // that the company has on it: the signal and the track under it, the
  // bridge and the canal below. What a town built is only paid for once.
  const area = tiles.length > 1;
  for (const tile of tiles.slice(0, CLEAR_AREA_SIDE * CLEAR_AREA_SIDE)) {
    let layer = 0;
    while (clearTile(tile, layer === 0 && !own) && area && layer < 4) {
      layer++;
    }
  }

  if (cost > 0) {
    spend(root, companyId, cost);
  }
  return removed > 0 ? { ok: true, cost } : fail(problem);
}

// Why a vehicle from this depot couldn't run between two stations, or null
// if it could
export function routeProblem(
  network: Network,
  depotTile: number,
  depot: Pick<DepotData, "kind" | "side">,
  from: Station,
  to: Station
) {
  const { size } = network;
  const { kind } = depot;
  // Planes fly over everything
  if (kind === "air") {
    return null;
  }
  const { depotLabel } = TRANSPORT[kind];
  const exit = neighbor(size, depotTile, depot.side);
  const noWayOut = `There is no way from this ${depotLabel.toLowerCase()} to ${from.name}`;

  if (kind === "road") {
    if (exit < 0 || !findRoadPath(network, exit, from.tiles)) {
      return noWayOut;
    }
    return findRoadPath(network, from.tiles[0], to.tiles) ? null : NO_WAY.road;
  }
  if (kind !== "rail") {
    const grid = gridOf(network, kind);
    if (exit < 0 || !findPath(grid, size, exit, from.tiles)) {
      return noWayOut;
    }
    return findPath(grid, size, from.tiles[0], to.tiles) ? null : NO_WAY[kind];
  }

  // Where the track is there but a train can't get round one of its
  // corners, the player is told so
  const railway = (
    start: number,
    heading: number,
    station: Station,
    anyCorner = false
  ) =>
    findRailPath(
      network,
      start,
      heading,
      (tile, arrived) => isPlatformEnd(network, station, tile, arrived),
      undefined,
      anyCorner
    );
  const tooSharp = "has a corner that is too sharp for a train";
  if (exit < 0 || !network.rail[exit]) {
    return noWayOut;
  }
  const way = railway(exit, depot.side, from);
  if (!way) {
    return railway(exit, depot.side, from, true)
      ? `The railway from this ${depotLabel.toLowerCase()} to ${from.name} ${tooSharp}`
      : noWayOut;
  }
  // From there the train goes on, or back the way it came
  const start = way[way.length - 1];
  if (railway(start, 0, to)) {
    return null;
  }
  return railway(start, 0, to, true)
    ? `The railway between these two stations ${tooSharp}`
    : NO_WAY.rail;
}

// What a player picked at a depot: which vehicle, and for a train, with how
// many carriages
export type Order = { depot: number; model: string; cars: number };

// Buys a vehicle at a depot, to run between two stations. It starts inside
// the depot and drives to the first station from there.
export function buyVehicle(
  root: Root,
  world: World,
  network: Network,
  companyId: string,
  order: Order,
  fromTile: number,
  toTile: number,
  now: number
): ActionResult {
  const vehicles = root.get("vehicles");
  const stations = liveStations(root, world.size);
  const from = stations.at(fromTile);
  const to = stations.at(toTile);
  const depot = root.get("depots").get(String(order.depot));
  const model = MODELS.find((each) => each.id === order.model);

  if (!root.get("companies").has(companyId)) {
    return fail("Your company isn't ready yet");
  }
  if (!depot || depot.owner !== companyId || model?.kind !== depot.kind) {
    return fail("Vehicles are bought at one of your depots");
  }
  if (!from || !to || from.id === to.id) {
    return fail("Pick two different stations");
  }
  if (from.owner !== companyId || to.owner !== companyId) {
    return fail("Vehicles can only stop at your own stations");
  }
  const { kind } = depot;
  if (from.kind !== kind || to.kind !== kind) {
    const { vehicleLabel, stationLabel } = TRANSPORT[kind];
    return fail(
      `A ${vehicleLabel.toLowerCase()} from this depot goes from ${stationLabel.toLowerCase()} to ${stationLabel.toLowerCase()}`
    );
  }
  const noWay = routeProblem(network, order.depot, depot, from, to);
  if (noWay) {
    return fail(noWay);
  }

  // A vehicle with nothing to carry would only cost money
  const cargo = [
    ...cargoBetween(world, from.tiles, to.tiles),
    ...cargoBetween(world, to.tiles, from.tiles),
  ];
  if (cargo.length === 0) {
    return fail(nothingToCarry(world, from, to));
  }

  let owned = 0;
  for (const vehicle of vehicles.values()) {
    if (
      vehicle.get("owner") === companyId &&
      vehicle.get("status") !== "wreck"
    ) {
      owned++;
    }
  }
  if (owned >= MAX_VEHICLES_PER_COMPANY) {
    return fail(`You can't own more than ${MAX_VEHICLES_PER_COMPANY} vehicles`);
  }

  const cars =
    kind === "rail"
      ? Math.max(1, Math.min(model.maxCars ?? 1, Math.round(order.cars)))
      : 0;
  const cost = priceOf(model, cars);
  if (cost > liveBalance(root, companyId)) {
    return fail("Not enough money");
  }

  vehicles.set(
    nanoid(),
    new LiveObject<VehicleData>({
      owner: companyId,
      kind,
      model: model.id,
      cars,
      stops: [from.id, to.id],
      // On its way out of the depot, to its first station
      leg: -1,
      path: [order.depot, neighbor(world.size, order.depot, depot.side)],
      status: "dock",
      from: 0,
      departAt: now,
      limit: 0,
      load: {},
      earned: 0,
      lastIncome: 0,
      trips: 0,
    })
  );
  spend(root, companyId, cost);
  return {
    ok: true,
    cost,
    message: `${from.name} → ${to.name}`,
  };
}

// Buys another vehicle like this one, for the same route, at the depot that
// the player picked for it
export function cloneVehicle(
  root: Root,
  world: World,
  network: Network,
  companyId: string,
  vehicleId: string,
  depotTile: number,
  now: number
): ActionResult {
  const vehicle = root.get("vehicles").get(vehicleId);
  if (!vehicle || vehicle.get("owner") !== companyId) {
    return fail("That vehicle isn't yours");
  }
  const kind = vehicle.get("kind");
  const stations = liveStations(root, world.size);
  const [from, to] = vehicle.get("stops").map((stop) => stations.at(stop));
  if (!from || !to) {
    return fail("One of its stations is gone");
  }

  const { depotLabel, vehicleLabel } = TRANSPORT[kind];
  const depot = root.get("depots").get(String(depotTile));
  if (!depot || depot.kind !== kind) {
    return fail(
      `A ${vehicleLabel.toLowerCase()} is bought at one of your ${depotLabel.toLowerCase()}s`
    );
  }
  if (depot.owner !== companyId) {
    return fail(`That ${depotLabel.toLowerCase()} belongs to another company`);
  }
  return buyVehicle(
    root,
    world,
    network,
    companyId,
    {
      depot: depotTile,
      model: vehicle.get("model"),
      cars: vehicle.get("cars"),
    },
    from.tile,
    to.tile,
    now
  );
}

export function sellVehicle(
  root: Root,
  companyId: string,
  vehicleId: string
): ActionResult {
  const vehicle = root.get("vehicles").get(vehicleId);
  if (!vehicle || vehicle.get("owner") !== companyId) {
    return fail("That vehicle isn't yours");
  }
  if (vehicle.get("status") === "wreck") {
    return fail("There's nothing left of it to sell");
  }
  return { ok: true, cost: -sellOff(root, vehicleId) };
}

// What changed about a vehicle, as the fields to write to Storage
function changesOf(before: Vehicle, after: Vehicle) {
  const changes: Partial<VehicleData> = {};
  if (after.path !== before.path) {
    changes.path = [...after.path];
  }
  if (after.load !== before.load) {
    changes.load = { ...after.load };
  }
  if (after.status !== before.status) {
    changes.status = after.status;
  }
  if (after.from !== before.from) {
    changes.from = after.from;
  }
  if (after.departAt !== before.departAt) {
    changes.departAt = after.departAt;
  }
  if (after.limit !== before.limit) {
    changes.limit = after.limit;
  }
  if (after.leg !== before.leg) {
    changes.leg = after.leg;
  }
  if (after.earned !== before.earned) {
    changes.earned = after.earned;
  }
  if (after.lastIncome !== before.lastIncome) {
    changes.lastIncome = after.lastIncome;
  }
  if (after.trips !== before.trips) {
    changes.trips = after.trips;
  }
  return changes;
}

// Moves every vehicle along up to `now`, and writes down what changed.
// Returns the crashes that happened, with the companies whose trains were
// wrecked in each.
export function runSimulation(
  root: Root,
  world: World,
  network: Network,
  now: number,
  memory: SimulationMemory
) {
  const live = root.get("vehicles");
  const vehicles = new Map<string, Vehicle>(Object.entries(live.toJSON()));
  const stations = new Map<string, StationData>(
    Object.entries(root.get("stations").toJSON())
  );
  const industries = new Map(root.get("industries").entries());

  const result = advance(
    world,
    network,
    vehicles,
    stations,
    industries,
    root.get("startedAt"),
    now,
    memory
  );

  for (const [id, vehicle] of result.vehicles) {
    const before = vehicles.get(id);
    if (before) {
      live.get(id)?.update(changesOf(before, vehicle));
    }
  }
  // The wreck of a train is cleared away. What the train had earned stays
  // with its company.
  for (const [id, vehicle] of result.removed) {
    const company = root.get("companies").get(vehicle.owner);
    company?.set("scrapped", (company.get("scrapped") ?? 0) + vehicle.earned);
    live.delete(id);
  }
  for (const [key, stock] of result.stocks) {
    root.get("stations").get(key)?.set("stock", stock);
  }
  for (const [id, state] of result.industries) {
    root.get("industries").set(id, state);
  }
  return result.crashes.map((crash) => ({
    tile: crash.tile,
    owners: crash.vehicles.flatMap((id) => {
      const owner = vehicles.get(id)?.owner;
      return owner === undefined ? [] : [owner];
    }),
  }));
}

// Writes down how every company is doing, once per period, for the graphs
// in the statistics window. Any client can do this: they would all write
// the same thing. `eager` clients write as soon as a period starts, the
// others only when nobody has for a while. `world` is the map with its
// towns as they are now. Returns whether anything was written.
export function recordStats(
  root: Root,
  world: World,
  now: number,
  eager: boolean
) {
  const stats = root.get("stats");
  const elapsed = Math.max(0, now - root.get("startedAt"));
  const index = Math.floor(elapsed / STATS_PERIOD_MS);
  const late = elapsed - index * STATS_PERIOD_MS > STATS_PERIOD_MS / 3;
  if (stats.has(String(index)) || !(eager || late)) {
    return false;
  }

  const companies: StatsSample["companies"] = {};
  for (const [id, company] of root.get("companies").entries()) {
    companies[id] = {
      balance: liveBalance(root, id),
      earned: company.get("banked") + (company.get("scrapped") ?? 0),
      vehicles: 0,
    };
  }
  for (const vehicle of root.get("vehicles").values()) {
    const entry = companies[vehicle.get("owner")];
    if (entry) {
      entry.earned += vehicle.get("earned");
      entry.vehicles += vehicle.get("status") === "wreck" ? 0 : 1;
    }
  }
  let freight = 0;
  for (const industry of root.get("industries").values()) {
    freight += industry.received;
  }
  stats.set(String(index), {
    companies,
    population: townStats(world).reduce(
      (sum, town) => sum + town.population,
      0
    ),
    freight,
  });

  // Only the last hour or so is kept
  for (const key of [...stats.keys()]) {
    if (Number(key) <= index - STATS_SAMPLES) {
      stats.delete(key);
    }
  }
  return true;
}

// Rooms from before the game had depots, signals and carriages are brought
// up to date the first time someone opens them: railways are joined wherever
// they touch, as they used to be, and vehicles carry on from where they
// were. Only this and a new map write `version`: `initialStorage` leaves it
// out, as Liveblocks adds what is missing from it to an existing room too.
// Returns whether anything had to be done.
//
// Every client calls this when it has loaded the room, also when the room is
// up to date already. Two players who open an old room at the same moment
// each add an empty `railPieces` of their own, of which only one stays: the
// player whose map is dropped may be the one who converted the track. So
// track without pieces is always converted, whatever `version` says.
export function upgradeStorage(root: Root, size: number) {
  // A room that is being played in keeps the map it has: one made the way
  // maps were made when it was started. One that nothing was built in yet
  // gets its map made the way they are made now.
  if (root.get("generator") === undefined) {
    const untouched = (
      [
        "roads",
        "rails",
        "canals",
        "stations",
        "depots",
        "bridges",
        "demolished",
      ] as const
    ).every((layer) => (root.get(layer)?.size ?? 0) === 0);
    root.set("generator", untouched ? MAP_GENERATOR : 1);
  }
  if (!root.get("railPieces")) {
    root.set("railPieces", new LiveMap());
  }
  if (!root.get("signals")) {
    root.set("signals", new LiveMap());
  }
  if (!root.get("depots")) {
    root.set("depots", new LiveMap());
  }
  if (!root.get("bridges")) {
    root.set("bridges", new LiveMap());
  }
  // Railways used to be joined side by side: a train could go from any
  // side of a tile that was joined to any other, and from an engine shed
  // onto the tile it faced. Each such way through a tile becomes a piece of
  // track.
  const rails = root.get("rails");
  const railPieces = root.get("railPieces");
  const railLinks = root.get("railLinks");
  const joinedAt = (key: string) => {
    const stored = railLinks?.get(key);
    let sides = 0;
    for (const side of SIDES) {
      const other = String(neighbor(size, Number(key), side));
      if (
        rails.has(other) &&
        (stored === undefined ||
          (stored & side && (railLinks?.get(other) ?? 0) & opposite(side)))
      ) {
        sides |= side;
      }
    }
    return sides;
  };
  const sheds = new Map<string, number>();
  for (const [key, depot] of root.get("depots").entries()) {
    if (depot.kind === "rail") {
      const exit = String(neighbor(size, Number(key), depot.side));
      sheds.set(exit, (sheds.get(exit) ?? 0) | opposite(depot.side));
    }
  }
  let converted = false;
  for (const key of rails.keys()) {
    if (railPieces.has(key)) {
      continue;
    }
    const sides = joinedAt(key) | (sheds.get(key) ?? 0);
    let track = 0;
    for (let index = 0; index < PIECES.length; index++) {
      if ((sides & PIECES[index]) === PIECES[index]) {
        track |= 1 << index;
      }
    }
    railPieces.set(key, track === 0 ? stubAt(sides) : track);
    converted = true;
  }
  if (root.get("version") === STORAGE_VERSION) {
    return converted;
  }

  for (const vehicle of root.get("vehicles").values()) {
    if (vehicle.get("status") !== undefined) {
      continue;
    }
    // They used to drive from one station to the next without stopping
    const path = vehicle.get("path");
    const stops = vehicle.get("stops");
    const moving = path.length >= 2;
    vehicle.update({
      model: DEFAULT_MODEL[vehicle.get("kind")],
      cars: vehicle.get("kind") === "rail" ? DEFAULT_CARS : 0,
      status: moving ? "run" : "lost",
      path: moving ? path : [Number(stops[vehicle.get("leg") % stops.length])],
      from: 0,
      limit: moving ? path.length - 1 : 0,
    });
  }
  root.set("version", STORAGE_VERSION);
  return true;
}

// Wipes everything players have built and starts over on a new map, which
// is never paused
export function resetGame(
  root: Root,
  seed: number,
  size: number,
  { climate, landscape }: MapOptions,
  wallTime: number
) {
  setSpeed(root, "play", wallTime);
  const now = timeOf(root, wallTime);
  root.update({
    version: STORAGE_VERSION,
    generator: MAP_GENERATOR,
    seed,
    size,
    climate,
    landscape,
    startedAt: now,
    towns: new LiveMap(),
    industries: new LiveMap(),
    stats: new LiveMap(),
    demolished: new LiveMap(),
    roads: new LiveMap(),
    rails: new LiveMap(),
    canals: new LiveMap(),
    railPieces: new LiveMap(),
    signals: new LiveMap(),
    depots: new LiveMap(),
    bridges: new LiveMap(),
    stations: new LiveMap(),
    vehicles: new LiveMap(),
    companies: new LiveMap(),
  });
}
