import { airportOf, hangarOf, runwayOf } from "../air";
import {
  AIRPORT_DEPTH,
  AIRPORT_WIDTH,
  BUILDINGS,
  CARGO,
  CATCHMENT,
  DOCK_CATCHMENT,
  CAR_GAP,
  LOAD_MS,
  TILE_H,
  TILE_W,
} from "../constants";
import { type Clock, gameTime } from "../clock";
import { cargoBetween, catchmentOf, formatMoney, loadOf } from "../economy";
import { cropOf, rowsNorthSouth } from "../fields";
import {
  along,
  altitudeAt,
  groundBetween,
  headDistance,
  isInside,
  modelOf,
  type PathPoint,
  planeLifts,
  planePoint,
  pointOnPath,
  shipPoint,
  shipSwerves,
  vehiclePoint,
} from "../motion";
import {
  countSides,
  EAST,
  hasShipLanes,
  isOpenWater,
  neighbor,
  type Network,
  NORTH,
  opposite,
  PIECES,
  roadSides,
  sidesOf,
  SOUTH,
  stubAt,
  WEST,
} from "../network";
import { hashInt } from "../rng";
import { greenSignals, signalKey } from "../simulation";
import { groupStations } from "../stations";
import { townStats } from "../towns";
import type {
  BridgeData,
  Cargo,
  CompanyData,
  GroundTransport,
  SignalKind,
  StationData,
  Tool,
  TrackKind,
  Transport,
  Vehicle,
} from "../types";
import {
  GRASS,
  INDUSTRY,
  INDUSTRY_SIZE,
  SAND,
  WATER,
  type World,
} from "../world";
import { type Bounds, Effects } from "./effects";
import {
  box,
  cast,
  castShadows,
  castUnder,
  type Ctx,
  gableRoof,
  HALF_H,
  HALF_W,
  onSlope,
  orientedBox,
  orientedProfile,
  type Point3,
  quad,
  shade,
  SHADOW_ALPHA,
  SHADOW_SOFT,
  soften,
  strut,
  tileAt,
  tileDiamond,
  windowBand,
  worldX,
  worldY,
} from "./shapes";
import {
  type CanvasFactory,
  createSprites,
  type Sprite,
  SHADOW_SCALE,
  shadowDrop,
  shadowImage,
  shadowReach,
  spriteImage,
  spriteScale,
} from "./sprites";
import {
  AIRPORT_TOPS,
  drawAirportTile,
  drawHangar,
  drawPlane,
  drawPlaneShadow,
  HANGAR_TOP,
} from "./aircraft";
import { LOOKS } from "./looks";
import {
  currentTheme,
  ink,
  outline,
  parseColor,
  reduceColors,
  type Theme,
} from "./theme";

export type Camera = {
  // World position at the center of the screen
  x: number;
  y: number;
  zoom: number;
};

export type Viewport = {
  width: number;
  height: number;
  dpr: number;
};

// Everything the renderer needs to draw a frame. The game keeps this object
// up to date from Liveblocks Storage and Presence, and the renderer reads it
// on every animation frame, so drawing never goes through React.
export type Scene = {
  network: Network;
  stations: ReadonlyMap<string, StationData>;
  vehicles: ReadonlyMap<string, Vehicle>;
  companies: ReadonlyMap<string, CompanyData>;
  // The company this player runs, if they picked one yet
  myCompany: string | null;
  tool: Tool;
  hover: number | null;
  // Tiles about to be built on or cleared while dragging
  preview: {
    tiles: number[];
    bad: ReadonlySet<number>;
    tone: "build" | "remove";
    // A railway that is being dragged shows as the line that it would lay,
    // from tile to tile in order: on a diagonal it cuts the corners of its
    // tiles, which marked whole would look like a zigzag
    line?: boolean;
  } | null;
  // The first station picked for a vehicle that is being bought
  routeFrom: number | null;
  selectedStation: number | null;
  selectedDepot: number | null;
  highlightedVehicle: string | null;
  // Other players' cursors, in tile coordinates
  cursors: { x: number; y: number; name: string; color: string }[];
  // Vehicles are drawn where they are on the game clock, so they stand
  // still while the game is paused
  clock: Clock;
  // Buildings are see-through, to show the stations and tracks behind them
  xray: boolean;
  // The side that a depot would face if it were built on the tile under
  // the pointer
  facing?: number | null;
};

// How many quarter turns an airport is turned, from the side of its hangar
// that its runway is on
const hangarTurns = (side: number) =>
  side === WEST ? 1 : side === NORTH ? 2 : side === EAST ? 3 : 0;

// The tiles that something stands on, and how tall it is there, in pixels
type Block = {
  x: number;
  y: number;
  size: number;
  top: number;
};

type StaticItem = {
  depth: number;
  sprite: Sprite;
  x: number;
  y: number;
  // Trees disappear when something is built on their tile
  tile: number;
  block: Block;
};

// The picture of all shadows has a pixel for every pixel of the page, or
// fewer when the map is seen from so close that the edges of shadows would
// be spread out by more than this many of its pixels
const SHADOW_SPREAD = 2;
// Edges that are spread out by less than this many pixels are left as they
// are drawn
const SHADOW_SHARP = 0.35;
// How solid buildings and trees are in x-ray mode
const XRAY_ALPHA = 0.22;
// How dark it is past the edges of the map, next to the water on it
const BEYOND_THE_MAP = 0.62;

type DynamicItem = {
  depth: number;
  draw: () => void;
  // For what is tall enough for a plane to go behind
  block?: Block;
};

// A plane or its shadow, at a point of the map and `height` pixels up
type Aloft = {
  depth: number;
  x: number;
  y: number;
  height: number;
  draw: () => void;
};

// How far a plane reaches to either side of its middle, in tiles, and how
// far down, in pixels
const WINGS = 0.3;
const BELLY = 10;
// A plane that is over the front of a tile is in front of what stands there
const FRONT = 0.3;
// Up to here a plane is among the vehicles on the ground, and goes behind
// the ones that are nearer to the camera
const NEAR_GROUND = 16;

// Whether something that stands on the map hides a plane, so that the plane
// has to be drawn first. The camera sees the plane along a line that runs
// from it toward the camera and climbs a tile's height per tile. What that
// line runs into is in front of the plane, and so is what the plane is in
// the middle of. What the line passes over is not, however near it is to
// the camera: a plane over the back of a low building is in front of it,
// and one that is low behind a tall building is behind it.
function hides(block: Block, plane: Aloft) {
  const { size, top } = block;
  const x = plane.x - block.x;
  const y = plane.y - block.y;
  if (Math.abs(x - y) >= size + 2 * WINGS) {
    return false;
  }
  for (let side = -WINGS; side <= WINGS; side += WINGS) {
    const enter = Math.max(-x - side, side - y);
    const leave = Math.min(size - x - side, size - y + side);
    if (
      enter > 0 &&
      enter < leave &&
      plane.height + TILE_H * enter < top + BELLY
    ) {
      return true;
    }
  }
  const front = size - FRONT;
  return x > 0 && y > 0 && x < front && y < front && plane.height < top;
}

type Popup = {
  x: number;
  y: number;
  text: string;
  color: string;
  startedAt: number;
};

type Label = {
  x: number;
  y: number;
  z: number;
  text: string;
  size: number;
  minZoom: number;
};

const POPUP_MS = 1800;
const POPUP_RISE = 60;
// How far above its center a town's name is drawn, depending on its tallest
// building (in the order of `BUILDINGS`)
const TOWN_LABEL_HEIGHTS = [58, 58, 62, 92, 150];
const MONEY_FONT = "Tahoma, Verdana, Geneva, sans-serif";
// How far above the middle of its tile a station's name sign is drawn: low
// enough to touch the tile, so it's clear which station it belongs to
const STATION_SIGN_HEIGHT = 20;
// How wide the wall of a canal's far bank looks, in tiles
const CANAL_WALL = 0.12;
const CANAL_OVERLAP = 0.05;

// Where a track leaves a tile toward each neighbor, in tile coordinates
// relative to the middle of the tile
const EDGE_OFFSETS: Record<number, [number, number]> = {
  [NORTH]: [0, -0.5],
  [EAST]: [0.5, 0],
  [SOUTH]: [0, 0.5],
  [WEST]: [-0.5, 0],
};
const DIRECTIONS = [NORTH, EAST, SOUTH, WEST];

// Adds the centerline of a track tile to a path, in tile coordinates: a
// straight line, a curve for corners, or one arm per neighbor for junctions.
// Returns whether the tile is a plain piece of track (not a junction).
function addTrackTile(path: Path2D, x: number, y: number, mask: number) {
  const cx = x + 0.5;
  const cy = y + 0.5;
  const arms = DIRECTIONS.filter((direction) => mask & direction).map(
    (direction) => EDGE_OFFSETS[direction]
  );

  if (arms.length === 0) {
    path.moveTo(cx - 0.25, cy);
    path.lineTo(cx + 0.25, cy);
    return true;
  }

  if (arms.length === 2) {
    const [a, b] = arms;
    path.moveTo(cx + a[0], cy + a[1]);
    if (a[0] === -b[0] && a[1] === -b[1]) {
      path.lineTo(cx + b[0], cy + b[1]);
    } else {
      path.quadraticCurveTo(cx, cy, cx + b[0], cy + b[1]);
    }
    return true;
  }

  for (const arm of arms) {
    path.moveTo(cx, cy);
    path.lineTo(cx + arm[0], cy + arm[1]);
  }
  return arms.length === 1;
}

// The same for a railway tile. A railway has no curves: each of its pieces
// runs straight from one side of the tile to another, across it or
// diagonally across one of its corners. Where a line ends, a stub runs from
// the side of the tile to its middle.
function addRailTile(path: Path2D, x: number, y: number, track: number) {
  const cx = x + 0.5;
  const cy = y + 0.5;
  if (track === 0) {
    path.moveTo(cx - 0.25, cy);
    path.lineTo(cx + 0.25, cy);
    return;
  }
  for (let index = 0; index < PIECES.length; index++) {
    if (track & (1 << index)) {
      const [a, b] = DIRECTIONS.filter((side) => PIECES[index] & side).map(
        (side) => EDGE_OFFSETS[side]
      );
      path.moveTo(cx + a[0], cy + a[1]);
      path.lineTo(cx + b[0], cy + b[1]);
    }
  }
  for (const side of DIRECTIONS) {
    if (track & stubAt(side)) {
      path.moveTo(cx, cy);
      path.lineTo(cx + EDGE_OFFSETS[side][0], cy + EDGE_OFFSETS[side][1]);
    }
  }
}

// How a road and a railway are painted along their centerline, from the
// widest stroke to the narrowest: width in tiles, color, and dashes. A road
// is a pavement and the asphalt. A railway is a ballast bed, sleepers across
// it, and two rails: one dark stroke with the bed and sleepers painted
// again inside.
type Stroke = readonly [width: number, color: string, dash?: number[]];
const ROAD_STROKES: readonly Stroke[] = [
  [0.58, "#b7b3a8"],
  [0.46, "#6d7179"],
  [0.42, "#7b8088"],
];
// How far toward the edge of its tile the middle of a garage's drive goes
// when no road meets it there, as a part of the way: the round end of the
// road's widest stroke then reaches the edge
const DRIVE_END = 0.4;
const ROAD_LINE: Stroke = [0.028, "rgba(255, 255, 255, 0.75)", [0.14, 0.11]];
const RAIL_STROKES: readonly Stroke[] = [
  [0.52, "#8f8674"],
  [0.46, "#aba28f"],
  [0.36, "#5d4a38", [0.05, 0.075]],
  [0.27, "#2c2f34"],
  [0.19, "#aba28f"],
  [0.19, "#5d4a38", [0.05, 0.075]],
  [0.25, "rgba(255, 255, 255, 0.18)", [0.02, 0.105]],
];

// How high the deck of a bridge is above the ground, in pixels, and how
// thick
const BRIDGE_HEIGHT = 15;
const BRIDGE_THICKNESS = 3;
// How far ahead of its middle and behind it a vehicle stands on its wheels,
// in tiles
const AXLE_REACH = 0.14;
// How long the propellers of a plane take to stop, and to start
const PROP_MS = 900;
// Bridge decks and the vehicles on them are drawn this much later than what
// is on the ground of their tile, so that they cover it
const BRIDGE_DEPTH = 1;

// How high a road vehicle or a train at a point of the map is above the
// ground, if it is on a bridge: up on its deck, or part of the way up one
// of its ramps. Null if it is on the ground.
function bridgeLift(
  network: Network,
  kind: Transport,
  x: number,
  y: number,
  dx: number,
  dy: number
) {
  const bridge = network.bridges.get(
    Math.floor(y) * network.size + Math.floor(x)
  );
  if (
    !bridge ||
    bridge.kind !== kind ||
    Math.abs(bridge.alongX ? dx : dy) < 0.9
  ) {
    return null;
  }
  if (bridge.low === undefined) {
    return BRIDGE_HEIGHT;
  }
  const along = bridge.alongX ? x - Math.floor(x) : y - Math.floor(y);
  return (
    BRIDGE_HEIGHT *
    (bridge.low === WEST || bridge.low === NORTH ? along : 1 - along)
  );
}

// The railing along both sides of a bridge: what is left to see of the
// widest layer of its deck, under the road or railway
const RAILING = "#6c7078";

// The solid strokes of a track that lie on top of each other, as the bands
// of color that are left to see of them: how far each reaches from the
// middle of the track, in tiles
type Band = { reach: number; color: readonly number[] };
function bandsOf(strokes: readonly Stroke[]) {
  const bands: Band[] = [];
  let reach = 0;
  for (let index = strokes.length - 1; index >= 0; index--) {
    const [width, color] = strokes[index];
    const parsed = parseColor(ink(color));
    if (parsed && width / 2 > reach) {
      reach = width / 2;
      bands.push({ reach, color: parsed });
    }
  }
  return bands;
}

// The color of those bands at `place` tiles from the middle, as a pixel
// that is `pixel` tiles wide shows it: a mix of the bands that it covers
function bandColor(bands: readonly Band[], place: number, pixel: number) {
  const from = place - pixel / 2;
  const to = place + pixel / 2;
  const mixed = [0, 0, 0];
  let inner = 0;
  bands.forEach(({ reach, color }, index) => {
    // The widest band goes on past its edge: the fill ends there
    const outer = index === bands.length - 1 ? Infinity : reach;
    const share =
      (Math.max(0, Math.min(to, outer) - Math.max(from, inner)) +
        Math.max(0, Math.min(to, -inner) - Math.max(from, -outer))) /
      pixel;
    for (let channel = 0; channel < 3; channel++) {
      mixed[channel] += color[channel] * share;
    }
    inner = reach;
  });
  return `rgb(${mixed.map(Math.round).join(", ")})`;
}

// One tile of a bridge: a deck, on a pier where there is room for one, or a
// ramp up to it, with its road or railway on top.
//
// The tiles of a bridge are drawn one by one, as other things come between
// them, and still have to look like one piece. Two things that are drawn
// side by side leave a faint line between them, as the pixels on the line
// are part of both, and each lets some of what is under it through. So
// every tile goes on a little under the next one, which is drawn after it,
// and no part of a tile is painted in layers, of which the lower ones would
// show where it ends.
function drawBridge(
  ctx: Ctx,
  x: number,
  y: number,
  bridge: BridgeData,
  pier: boolean
) {
  const { alongX, low, kind } = bridge;
  const half = kind === "rail" ? 0.29 : 0.32;
  // A point of the bridge, from how far along and across its tile it is
  const at = (along: number, across: number, z: number): Point3 =>
    alongX ? [x + along, y + across, z] : [x + across, y + along, z];
  const near = 0.5 + half;
  const far = 0.5 - half;
  const rising = low === WEST || low === NORTH;
  const concrete = "#a9a59b";
  // The shadow of the deck, or of the ramp: nothing else of a bridge is a
  // shape that has one, but for its piers
  const high = rising ? 1 : 0;
  cast(
    0,
    0,
    low === undefined
      ? [BRIDGE_HEIGHT - BRIDGE_THICKNESS, BRIDGE_HEIGHT].flatMap((z) => [
          at(0, far, z),
          at(1, far, z),
          at(1, near, z),
          at(0, near, z),
        ])
      : [
          at(0, far, 0),
          at(1, far, 0),
          at(1, near, 0),
          at(0, near, 0),
          at(high, far, BRIDGE_HEIGHT),
          at(high, near, BRIDGE_HEIGHT),
        ],
    true
  );
  // How far the tile goes on under the next one: a pixel and a half. The
  // last tile of a bridge is the ramp down from it.
  const overlap =
    low === undefined || rising
      ? Math.min(
          0.25,
          1.5 / (Math.hypot(HALF_W, HALF_H) * ctx.getTransform().a)
        )
      : 0;

  if (low === undefined && pier) {
    box(
      ctx,
      0,
      0,
      ...(alongX
        ? ([x, y + far + 0.05, x + 0.1, y + near - 0.05] as const)
        : ([x + far + 0.05, y, x + near - 0.05, y + 0.1] as const)),
      0,
      BRIDGE_HEIGHT - BRIDGE_THICKNESS,
      shade(concrete, 0.9)
    );
  } else if (low !== undefined && rising) {
    // The end of the ramp that faces the camera, under the deck
    quad(
      ctx,
      0,
      0,
      [
        at(1, far, BRIDGE_HEIGHT),
        at(1, near, BRIDGE_HEIGHT),
        at(1, near, 0),
        at(1, far, 0),
      ],
      shade(concrete, alongX ? 0.72 : 0.84)
    );
  }
  // The side that faces the camera: of the deck, or of all of a ramp
  const side = shade(concrete, alongX ? 0.84 : 0.72);
  const foot = BRIDGE_HEIGHT - BRIDGE_THICKNESS;
  const corner = (along: number, z: number) => {
    const [cornerX, cornerY] = at(along, near, 0);
    return [worldX(cornerX, cornerY), worldY(cornerX, cornerY) - z] as const;
  };
  // A stretch of the side of a deck. The lines of themes that outline things
  // aren't drawn around it: they would be where two tiles meet.
  const deckSide = (from: number, to: number) => {
    ctx.beginPath();
    ctx.moveTo(...corner(from, BRIDGE_HEIGHT));
    ctx.lineTo(...corner(to, BRIDGE_HEIGHT));
    ctx.lineTo(...corner(to, foot));
    ctx.lineTo(...corner(from, foot));
    ctx.fillStyle = ink(side);
    ctx.fill();
  };
  if (low === undefined) {
    deckSide(0, 1 + overlap);
    // Those lines run along the top and the bottom of the side instead
    ctx.beginPath();
    for (const z of [BRIDGE_HEIGHT, foot]) {
      ctx.moveTo(...corner(0, z));
      ctx.lineTo(...corner(1, z));
    }
    outline(ctx);
  } else {
    ctx.beginPath();
    ctx.moveTo(...corner(high, BRIDGE_HEIGHT));
    ctx.lineTo(...corner(1 - high, 0));
    ctx.lineTo(...corner(high, 0));
    ctx.fillStyle = ink(side);
    ctx.fill();
    // And all around the side of a ramp, but for where that of the deck
    // goes on
    ctx.beginPath();
    ctx.moveTo(...corner(high, foot));
    ctx.lineTo(...corner(high, 0));
    ctx.lineTo(...corner(1 - high, 0));
    ctx.lineTo(...corner(high, BRIDGE_HEIGHT));
    outline(ctx);
    if (rising) {
      deckSide(1 - overlap, 1 + overlap);
    }
  }

  // What is on top is painted like it is on the ground, on a plane that is
  // lifted, or tilted for a ramp
  const slope = low === undefined ? 0 : rising ? 1 : -1;
  const base =
    low === undefined ? 1 : rising ? -(alongX ? x : y) : (alongX ? x : y) + 1;
  ctx.save();
  ctx.transform(
    HALF_W,
    HALF_H - (alongX ? slope * BRIDGE_HEIGHT : 0),
    -HALF_W,
    HALF_H - (alongX ? 0 : slope * BRIDGE_HEIGHT),
    0,
    -base * BRIDGE_HEIGHT
  );
  // How many tiles across the bridge a pixel of the screen is
  const matrix = ctx.getTransform();
  const pixel =
    (alongX ? Math.hypot(matrix.a, matrix.b) : Math.hypot(matrix.c, matrix.d)) /
    Math.abs(matrix.a * matrix.d - matrix.b * matrix.c);
  const [lineX, lineY] = at(0, 0.5, 0);
  const [endX, endY] = at(1, 0.5, 0);
  const line = new Path2D();
  line.moveTo(lineX, lineY);
  line.lineTo(endX, endY);
  ctx.lineCap = "butt";

  // Solid strokes that follow each other are painted as one, with their
  // colors side by side: where one borders on the next, the color changes
  // over the width of a pixel, like the edge of a stroke
  let solid: Stroke[] = [];
  const paintSolid = () => {
    const bands = bandsOf(solid);
    solid = [];
    if (bands.length === 0) {
      return;
    }
    const { reach } = bands[bands.length - 1];
    const places = new Set([-reach, reach]);
    for (const band of bands.slice(0, -1)) {
      for (const place of [band.reach - pixel / 2, band.reach + pixel / 2]) {
        const within = Math.max(-reach, Math.min(reach, place));
        places.add(within).add(-within);
      }
    }
    const [fromX, fromY] = at(0, 0.5 - reach, 0);
    const [toX, toY] = at(0, 0.5 + reach, 0);
    const gradient = ctx.createLinearGradient(fromX, fromY, toX, toY);
    for (const place of places) {
      gradient.addColorStop(
        (place + reach) / (2 * reach),
        bandColor(bands, place, pixel)
      );
    }
    ctx.fillStyle = gradient;
    ctx.fillRect(
      fromX,
      fromY,
      alongX ? 1 + overlap : 2 * reach,
      alongX ? 2 * reach : 1 + overlap
    );
  };
  for (const stroke of [
    [half * 2, RAILING] as const,
    ...(kind === "rail" ? RAIL_STROKES : [...ROAD_STROKES, ROAD_LINE]),
  ]) {
    const [width, color, dash] = stroke;
    if (!dash) {
      solid.push(stroke);
      continue;
    }
    paintSolid();
    // Dashes start on half a gap, so none of them is where two tiles meet
    ctx.lineWidth = width;
    ctx.strokeStyle = ink(color);
    ctx.setLineDash(dash);
    ctx.lineDashOffset = -dash[1] / 2;
    ctx.stroke(line);
  }
  paintSolid();
  ctx.restore();
}

// Where a signal is, and which way the trains that it is for are going. It
// is on the piece of track that runs to its side of the tile, three
// quarters of the way along: trains wait for it in the middle.
function signalPlace(network: Network, tile: number, side: number) {
  const { size } = network;
  const [bx, by] = EDGE_OFFSETS[side];
  const from = sidesOf(network.track[tile]) & ~side;
  const [ax, ay] = countSides(from) === 1 ? EDGE_OFFSETS[from] : [-bx, -by];
  const length = Math.hypot(bx - ax, by - ay);
  return {
    x: (tile % size) + 0.5 + ax + (bx - ax) * 0.75,
    y: Math.floor(tile / size) + 0.5 + ay + (by - ay) * 0.75,
    dx: (bx - ax) / length,
    dy: (by - ay) / length,
  };
}

// An arrow painted on the track at a signal, pointing the way of the trains
// that the signal is for
function addSignalArrow(
  path: Path2D,
  x: number,
  y: number,
  dx: number,
  dy: number
) {
  const point = (along: number, across: number) =>
    [x + dx * along - dy * across, y + dy * along + dx * across] as const;
  path.moveTo(...point(0.1, 0));
  path.lineTo(...point(-0.08, 0.085));
  path.lineTo(...point(-0.03, 0));
  path.lineTo(...point(-0.08, -0.085));
  path.closePath();
}

// A point on a crop row: `across` is from one edge of the tile to the other,
// `along` is from the near edge to the far edge of that row.
function cropRowStart(
  px: number,
  py: number,
  ax: number,
  ay: number,
  across: number
) {
  return [px - ax * across * HALF_W, py + ay * across * HALF_H] as const;
}

function cropRowPoint(
  px: number,
  py: number,
  ax: number,
  ay: number,
  across: number,
  along: number
) {
  const [sx, sy] = cropRowStart(px, py, ax, ay, across);
  return [sx + ax * HALF_W * along, sy + ay * HALF_H * along] as const;
}

// A square piece of the ground, of `TERRAIN_CHUNK` tiles on each side
type TerrainChunk = {
  // Every tile of the same color, as one shape
  ground: { color: string; path: Path2D }[];
  // Standing crop between the furrows, and short strokes on top
  cropBands: { color: string; path: Path2D }[];
  cropStalks: { color: string; path: Path2D }[];
  // The furrows between crop bands
  rows: { color: string; path: Path2D }[];
  grid: Path2D;
  ripples: Path2D;
  // The part of the map it covers, in world coordinates
  left: number;
  right: number;
  top: number;
  bottom: number;
};

const TERRAIN_CHUNK = 16;
// Row crop: wide bands, stalk strokes, darker furrows
const CROP_BAND_INSET = 0.06;
const CROP_BAND_ALPHA = 0.78;
const CROP_STALK_ALPHA = 0.45;
const CROP_STALK_WIDTH = 1.45;
const CROP_FURROW_ALPHA = 0.34;
const CROP_FURROW_WIDTH = 0.48;
// From far away the ground is drawn from a picture of the whole map, which
// is no wider than this
const FAR_PICTURE_WIDTH = 4096;

// The ground is kept as shapes rather than as a picture, so the edges of
// tiles stay sharp however far the map is zoomed in. It is cut in pieces, so
// that on a big map only the pieces in view are drawn.
function buildTerrain(world: World) {
  const chunks: TerrainChunk[] = [];
  for (let y = 0; y < world.size; y += TERRAIN_CHUNK) {
    for (let x = 0; x < world.size; x += TERRAIN_CHUNK) {
      chunks.push(buildTerrainChunk(world, x, y));
    }
  }
  return chunks;
}

function buildTerrainChunk(world: World, x0: number, y0: number): TerrainChunk {
  const { size } = world;
  const x1 = Math.min(size, x0 + TERRAIN_CHUNK);
  const y1 = Math.min(size, y0 + TERRAIN_CHUNK);
  const look = LOOKS[world.climate];
  const ground = new Map<string, Path2D>();
  const cropBands = new Map<string, Path2D>();
  const cropStalks = new Map<string, Path2D>();
  const rows = new Map<string, Path2D>();
  const grid = new Path2D();
  const ripples = new Path2D();
  const pathOf = (paths: Map<string, Path2D>, color: string) => {
    let path = paths.get(color);
    if (!path) {
      path = new Path2D();
      paths.set(color, path);
    }
    return path;
  };
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const tile = y * size + x;
      const variation = world.shade[tile] / 255;
      const terrain = world.terrain[tile];
      const px = worldX(x, y);
      const py = worldY(x, y);

      if (terrain === WATER) {
        if (variation > 0.86) {
          ripples.moveTo(px - 7, py + HALF_H);
          ripples.lineTo(px + 5, py + HALF_H);
        }
        continue;
      }

      let base = look.grass;
      if (terrain === SAND) {
        base = look.sand;
      } else if (terrain === GRASS && world.trees[tile] > 0) {
        base = look.wooded;
      }
      const field = world.fields[tile];
      const crop = field > 0 ? look.crops[cropOf(field)] : null;
      // A field is one color all over
      const color = crop
        ? crop.soil
        : shade(base, 0.95 + Math.round(variation * 5) * 0.02);
      const path = pathOf(ground, color);

      // Slightly oversized, so neighboring tiles leave no gaps
      path.moveTo(px, py - 0.5);
      path.lineTo(px + HALF_W + 1, py + HALF_H);
      path.lineTo(px, py + TILE_H + 0.5);
      path.lineTo(px - HALF_W - 1, py + HALF_H);
      path.closePath();

      if (crop) {
        const h = hashInt(tile + world.seed);
        const [ax, ay] = rowsNorthSouth(field) ? [-1, 1] : [1, 1];
        const bandCount = 3 + (h % 2);
        const inset = CROP_BAND_INSET / bandCount;
        const bands = pathOf(cropBands, crop.crop);
        const stalks = pathOf(cropStalks, shade(crop.crop, 0.92));
        const furrows = pathOf(rows, crop.furrow);
        for (let band = 0; band < bandCount; band++) {
          const t0 = band / bandCount + inset;
          const t1 = (band + 1) / bandCount - inset;
          const [s0x, s0y] = cropRowStart(px, py, ax, ay, t0);
          const [e0x, e0y] = cropRowPoint(px, py, ax, ay, t0, 1);
          const [e1x, e1y] = cropRowPoint(px, py, ax, ay, t1, 1);
          const [s1x, s1y] = cropRowStart(px, py, ax, ay, t1);
          bands.moveTo(s0x, s0y);
          bands.lineTo(e0x, e0y);
          bands.lineTo(e1x, e1y);
          bands.lineTo(s1x, s1y);
          bands.closePath();

          const across = (t0 + t1) / 2;
          const stalkN = 4 + ((h >> (band * 3)) & 3);
          for (let s = 0; s < stalkN; s++) {
            const along =
              0.08 + ((h >> (s * 5 + band * 7)) & 63) / (stalkN + 5);
            const length = 0.14 + ((h >> (s * 4 + 2)) & 19) / 90;
            const acrossJ =
              across + (((h >> (s * 3 + 1)) & 7) - 3) / (bandCount * 28);
            const [x0, y0] = cropRowPoint(px, py, ax, ay, acrossJ, along);
            const [x1, y1] = cropRowPoint(
              px,
              py,
              ax,
              ay,
              acrossJ,
              Math.min(0.98, along + length)
            );
            stalks.moveTo(x0, y0);
            stalks.lineTo(x1, y1);
          }
        }
        for (let f = 1; f < bandCount; f++) {
          const t = f / bandCount;
          const [sx, sy] = cropRowStart(px, py, ax, ay, t);
          const [ex, ey] = cropRowPoint(px, py, ax, ay, t, 1);
          furrows.moveTo(sx, sy);
          furrows.lineTo(ex, ey);
        }
      }

      // A faint grid helps with lining things up
      grid.moveTo(px - HALF_W, py + HALF_H);
      grid.lineTo(px, py + TILE_H);
      grid.lineTo(px + HALF_W, py + HALF_H);
    }
  }

  return {
    ground: [...ground].map(([color, path]) => ({ color, path })),
    cropBands: [...cropBands].map(([color, path]) => ({ color, path })),
    cropStalks: [...cropStalks].map(([color, path]) => ({ color, path })),
    rows: [...rows].map(([color, path]) => ({ color, path })),
    grid,
    ripples,
    left: worldX(x0, y1) - 1,
    right: worldX(x1, y0) + 1,
    top: worldY(x0, y0) - 1,
    bottom: worldY(x1, y1) + 1,
  };
}

// Black or white, whichever reads best on top of a #rrggbb color
function inkOn(color: string) {
  const value = parseInt(color.slice(1), 16);
  const luminance =
    0.299 * ((value >> 16) & 255) +
    0.587 * ((value >> 8) & 255) +
    0.114 * (value & 255);
  return luminance > 150 ? "#171717" : "#ffffff";
}

function pill(
  ctx: Ctx,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
) {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + width, y, x + width, y + height, radius);
  ctx.arcTo(x + width, y + height, x, y + height, radius);
  ctx.arcTo(x, y + height, x, y, radius);
  ctx.arcTo(x, y, x + width, y, radius);
  ctx.closePath();
}

export class Renderer {
  private world: World;
  private readonly fontFamily: string;
  private terrain: TerrainChunk[];
  private readonly createCanvas: CanvasFactory;
  // A picture of all the ground, made the first time the map is seen from
  // far away. Drawing thousands of tiny tiles one by one is slow.
  private farTerrain: HTMLCanvasElement | null = null;
  private farTerrainTheme: Theme | null = null;
  // Small pictures of the main view and of a second view, for themes that
  // draw the map with big pixels
  private readonly small: (HTMLCanvasElement | null)[] = [null, null];
  // For themes with sunlight: what they paint over the map, a picture of
  // all the shadows in each of the two views, and a canvas that nobody
  // looks at, for what is drawn while shadows are cast
  private effects: Effects | null = null;
  private water: Path2D | null = null;
  private shores: { canal: Uint8Array; surf: Path2D; shallows: Path2D } | null =
    null;
  private readonly shadows: (HTMLCanvasElement | null)[] = [null, null];
  private readonly softShadows: (HTMLCanvasElement | null)[] = [null, null];
  private unseen: Ctx | null = null;
  private readonly sprites: ReturnType<typeof createSprites>;
  private statics: StaticItem[] = [];
  private labels: Label[] = [];

  private trackNetwork: Network | null = null;
  private airports = new Set<number>();
  private airportsOf: Scene["stations"] | null = null;
  private roadPath = new Path2D();
  private roadLinePath = new Path2D();
  private roadBridgePath = new Path2D();
  private railPath = new Path2D();
  private railBridgePath = new Path2D();
  private signalArrowPath = new Path2D();
  private canalPath = new Path2D();
  private canalWallPath = new Path2D();
  private canalBankPath = new Path2D();

  private seenVehicles: ReadonlyMap<string, Vehicle> | null = null;
  private trips = new Map<string, number>();
  private routes = new Map<string, { passengers: boolean; freight: boolean }>();
  private routeStations: ReadonlyMap<string, StationData> | null = null;
  private popups: Popup[] = [];

  // Where town names were last drawn on screen, so they can be clicked
  private detail = spriteScale(1);
  private townLabels: { town: number; x: number; y: number; width: number }[] =
    [];

  constructor(world: World, createCanvas: CanvasFactory, fontFamily: string) {
    this.world = world;
    this.fontFamily = fontFamily;
    this.terrain = buildTerrain(world);
    this.createCanvas = createCanvas;
    this.sprites = createSprites(createCanvas, world.climate);
    this.populate();
  }

  // Swaps in a version of the same map with different buildings on it (for
  // example after a house was demolished). The terrain doesn't change, so
  // only the list of things standing on it is rebuilt.
  setWorld(world: World) {
    if (world !== this.world) {
      const before = this.world.fields;
      this.world = world;
      if (world.fields !== before) {
        this.replant(before);
      }
      this.populate();
    }
  }

  // Towns grow over fields, so the ground isn't the same there afterwards.
  // Only the pieces of it that changed are made again.
  private replant(before: Uint8Array) {
    const { world } = this;
    const { size, fields } = world;
    const across = Math.ceil(size / TERRAIN_CHUNK);
    const stale = new Set<number>();
    for (let tile = 0; tile < fields.length; tile++) {
      if (fields[tile] === before[tile]) {
        continue;
      }
      const x = tile % size;
      const y = Math.floor(tile / size);
      for (const [dx, dy] of Object.values(EDGE_OFFSETS)) {
        const cx = Math.floor(
          Math.min(size - 1, Math.max(0, x + dx)) / TERRAIN_CHUNK
        );
        const cy = Math.floor(
          Math.min(size - 1, Math.max(0, y + dy)) / TERRAIN_CHUNK
        );
        stale.add(cy * across + cx);
      }
    }
    if (stale.size === 0) {
      return;
    }
    this.terrain = this.terrain.map((chunk, index) =>
      stale.has(index)
        ? buildTerrainChunk(
            world,
            (index % across) * TERRAIN_CHUNK,
            Math.floor(index / across) * TERRAIN_CHUNK
          )
        : chunk
    );
    this.farTerrain = null;
  }

  private populate() {
    const { world } = this;
    this.statics = [];
    this.labels = [];
    this.trackNetwork = null;
    this.water = null;
    this.shores = null;
    this.routes.clear();

    const { sprites } = this;
    const { size } = world;
    const place = (
      sprite: Sprite,
      x: number,
      y: number,
      footprint: number,
      tile: number
    ) => {
      this.statics.push({
        depth: x + y + footprint,
        sprite,
        x: worldX(x, y) - sprite.ax,
        y: worldY(x, y) - sprite.ay,
        tile,
        block: { x, y, size: footprint, top: sprite.top },
      });
    };

    for (let tile = 0; tile < size * size; tile++) {
      const count = world.trees[tile];
      if (count > 0) {
        const variants = sprites.trees[Math.min(count, 3) - 1];
        const variant = variants[hashInt(tile + world.seed) % variants.length];
        place(variant, tile % size, Math.floor(tile / size), 1, tile);
      }
    }
    for (let index = 0; index < world.houses.length; index++) {
      const house = world.houses[index];
      if (world.houseAt[house.y * size + house.x] !== index) {
        continue;
      }
      const colors = sprites.houses[house.variant];
      const color = colors[hashInt(house.y * size + house.x) % colors.length];
      place(color, house.x, house.y, BUILDINGS[house.variant].size ?? 1, -1);
    }
    for (const industry of world.industries) {
      place(
        sprites.industries[industry.type],
        industry.x,
        industry.y,
        INDUSTRY_SIZE,
        -1
      );
      this.labels.push({
        x: industry.x + 1,
        y: industry.y + 1,
        z: 58,
        text: INDUSTRY[industry.type].label,
        size: 11,
        minZoom: 0.55,
      });
    }
    this.statics.sort((a, b) => a.depth - b.depth);
  }

  // The town whose name is drawn at this point of the screen, if any
  townAt(screenX: number, screenY: number) {
    for (const label of this.townLabels) {
      if (
        Math.abs(screenX - label.x) <= label.width / 2 + 4 &&
        Math.abs(screenY - label.y) <= 12
      ) {
        return label.town;
      }
    }
    return null;
  }

  render(
    ctx: Ctx,
    viewport: Viewport,
    camera: Camera,
    scene: Scene,
    now: number,
    // A second, smaller view of the same map, e.g. the camera that follows
    // a vehicle. It only shows the map itself, without labels or markers.
    secondary = false
  ) {
    const { width, height, dpr } = viewport;
    const { zoom } = camera;
    const { pixel } = currentTheme();
    const time = gameTime(scene.clock, now);

    if (pixel > 1) {
      // The map is drawn small, reduced to a few colors, and then blown up
      const index = secondary ? 1 : 0;
      const picture = (this.small[index] ??= this.createCanvas(1, 1));
      const smallWidth = Math.ceil(width / pixel);
      const smallHeight = Math.ceil(height / pixel);
      if (picture.width !== smallWidth || picture.height !== smallHeight) {
        picture.width = smallWidth;
        picture.height = smallHeight;
      }
      const small = picture.getContext("2d", { willReadFrequently: true });
      if (small) {
        this.drawMap(
          small,
          { width, height, dpr: 1 / pixel },
          camera,
          scene,
          time,
          secondary,
          now
        );
        reduceColors(small, smallWidth, smallHeight);
        ctx.setTransform(dpr * pixel, 0, 0, dpr * pixel, 0, 0);
        ctx.globalAlpha = 1;
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(picture, 0, 0);
        ctx.imageSmoothingEnabled = true;
      }
    } else {
      this.drawMap(ctx, viewport, camera, scene, time, secondary, now);
    }
    if (secondary) {
      return;
    }

    ctx.setTransform(
      dpr * zoom,
      0,
      0,
      dpr * zoom,
      dpr * (width / 2 - camera.x * zoom),
      dpr * (height / 2 - camera.y * zoom)
    );
    this.drawOverlays(ctx, scene, zoom);

    // Labels and markers keep the same size on screen whatever the zoom
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const screenX = (wx: number) => (wx - camera.x) * zoom + width / 2;
    const screenY = (wy: number) => (wy - camera.y) * zoom + height / 2;
    this.drawLabels(ctx, scene, zoom, screenX, screenY, now, time);
  }

  // The map itself: the ground and everything that stands or moves on it
  private drawMap(
    ctx: Ctx,
    viewport: Viewport,
    camera: Camera,
    scene: Scene,
    time: number,
    secondary: boolean,
    now: number
  ) {
    const { width, height, dpr } = viewport;
    const { zoom } = camera;
    // Water moves by the clock on the wall, also when the game is paused
    const seconds = (now % 3_600_000) / 1000;
    const effects = currentTheme().sunlight
      ? (this.effects ??= new Effects(this.createCanvas))
      : null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    // Past the edges of the map it is darker than its water, so that it
    // shows where the map ends
    const { water } = LOOKS[this.world.climate];
    ctx.fillStyle = ink(shade(water, BEYOND_THE_MAP));
    ctx.fillRect(0, 0, width, height);

    ctx.setTransform(
      dpr * zoom,
      0,
      0,
      dpr * zoom,
      dpr * (width / 2 - camera.x * zoom),
      dpr * (height / 2 - camera.y * zoom)
    );
    const { size } = this.world;
    ctx.beginPath();
    ctx.moveTo(worldX(0, 0), worldY(0, 0));
    ctx.lineTo(worldX(size, 0), worldY(size, 0));
    ctx.lineTo(worldX(size, size), worldY(size, size));
    ctx.lineTo(worldX(0, size), worldY(0, size));
    ctx.closePath();
    ctx.fillStyle = ink(water);
    ctx.fill();

    const left = camera.x - width / 2 / zoom;
    const right = camera.x + width / 2 / zoom;
    const top = camera.y - height / 2 / zoom;
    const bottom = camera.y + height / 2 / zoom;
    const bounds = { left, right, top, bottom };

    if (effects) {
      const { surf, shallows } = this.findShores(scene.network);
      this.onWater(
        ctx,
        (this.water ??= this.findWater()),
        () => effects.water(ctx, bounds, seconds),
        () => {
          effects.shallows(ctx, shallows);
          effects.surf(ctx, surf, seconds);
        }
      );
    }
    this.drawTerrain(ctx, zoom, dpr, left, right, top, bottom);
    effects?.ground(ctx, bounds);
    // A canal is water like any other: it is shallow along its banks, with
    // no line where it meets a river or the sea
    this.drawCanals(
      ctx,
      scene.network,
      effects && {
        water: () => effects.water(ctx, bounds, seconds),
        shallows: () =>
          effects.shallows(ctx, this.findShores(scene.network).shallows),
      }
    );

    this.drawStationPads(ctx, scene);
    const { dynamics, underBridges, flying, drawOn } = this.collectDynamics(
      ctx,
      scene,
      time
    );
    const airports = this.airportTiles(scene.stations);
    // Trees disappear when something is built on their tile
    const cleared = (tile: number) =>
      tile >= 0 &&
      (scene.network.road[tile] > 0 ||
        scene.network.rail[tile] > 0 ||
        scene.network.canal[tile] > 0 ||
        scene.network.depots.has(tile) ||
        scene.network.bridges.has(tile) ||
        airports.has(tile));
    for (const ship of underBridges) {
      ship.draw();
    }
    this.drawTracks(ctx, scene.network);
    if (effects) {
      this.drawShadows(
        ctx,
        viewport,
        camera,
        bounds,
        [...underBridges, ...dynamics, ...flying],
        drawOn,
        cleared,
        secondary
      );
    }

    // Buildings, trees, stations and vehicles, from the back of the map to
    // the front, so that things closer to the camera cover what's behind
    // Sprites only keep one version of their picture, so a second view
    // makes do with the one the main view asked for
    if (!secondary) {
      this.detail = spriteScale(dpr * zoom);
    }
    const { detail } = this;
    // Planes wait until the first thing that hides them comes up, and are
    // drawn right before it. The ones that nothing hides come last.
    let waiting = flying.length;
    const release = (depth: number, block: Block | undefined) => {
      let kept = 0;
      for (let index = 0; index < waiting; index++) {
        const plane = flying[index];
        if (
          block
            ? hides(block, plane)
            : plane.height < NEAR_GROUND && depth > plane.depth
        ) {
          plane.draw();
        } else {
          flying[kept++] = plane;
        }
      }
      waiting = kept;
    };
    let staticIndex = 0;
    let dynamicIndex = 0;
    while (
      staticIndex < this.statics.length ||
      dynamicIndex < dynamics.length
    ) {
      const item = this.statics[staticIndex];
      const dynamic = dynamics[dynamicIndex];
      if (!dynamic || (item && item.depth <= dynamic.depth)) {
        staticIndex++;
        const { sprite } = item;
        const hidden =
          item.x > right ||
          item.y > bottom ||
          item.x + sprite.width < left ||
          item.y + sprite.height < top ||
          cleared(item.tile);
        if (!hidden) {
          release(item.depth, item.block);
          if (scene.xray) {
            ctx.globalAlpha = XRAY_ALPHA;
          }
          ctx.drawImage(
            spriteImage(sprite, detail),
            item.x,
            item.y,
            sprite.width,
            sprite.height
          );
          if (scene.xray) {
            ctx.globalAlpha = 1;
          }
        }
      } else {
        dynamicIndex++;
        release(dynamic.depth, dynamic.block);
        dynamic.draw();
      }
    }
    for (let index = 0; index < waiting; index++) {
      flying[index].draw();
    }
    effects?.finish(ctx, viewport, secondary);
  }

  // All the water of the map that isn't a canal, as squares on the grid of
  // tiles
  private findWater() {
    const { size, terrain } = this.world;
    const wet = (x: number, y: number) =>
      x >= 0 && x < size && terrain[y * size + x] === WATER;
    const water = new Path2D();
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (wet(x, y) && !wet(x - 1, y)) {
          let to = x;
          while (wet(to + 1, y)) {
            to++;
          }
          water.rect(x, y, to + 1 - x, 1);
        }
      }
    }
    return water;
  }

  // The lines on the grid of tiles where water meets the land. Along all of
  // them the water is shallow, in a canal as well. The surf only comes in
  // on the shore of the water that the map came with: a canal has walls,
  // and where it runs into other water there is no shore at all.
  private findShores(network: Network) {
    if (this.shores?.canal === network.canal) {
      return this.shores;
    }
    const { size, terrain } = this.world;
    const { canal } = network;
    const SEA = 1;
    const CANAL = 2;
    const waterAt = (x: number, y: number) =>
      x < 0 || y < 0 || x >= size || y >= size
        ? SEA
        : terrain[y * size + x] === WATER
          ? SEA
          : canal[y * size + x] === 1
            ? CANAL
            : 0;
    const surf = new Path2D();
    const shallows = new Path2D();
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const here = waterAt(x, y);
        if (here === 0) {
          continue;
        }
        const edge = (
          toX: number,
          toY: number,
          x0: number,
          y0: number,
          x1: number,
          y1: number
        ) => {
          if (waterAt(toX, toY) !== 0) {
            return;
          }
          shallows.moveTo(x0, y0);
          shallows.lineTo(x1, y1);
          if (here === SEA) {
            surf.moveTo(x0, y0);
            surf.lineTo(x1, y1);
          }
        };
        edge(x, y - 1, x, y, x + 1, y);
        edge(x, y + 1, x, y + 1, x + 1, y + 1);
        edge(x - 1, y, x, y, x, y + 1);
        edge(x + 1, y, x + 1, y, x + 1, y + 1);
      }
    }
    this.shores = { canal, surf, shallows };
    return this.shores;
  }

  // Paints only where there is water: `where` is on the grid of tiles, and
  // so is what `onTiles` paints
  private onWater(
    ctx: Ctx,
    where: Path2D,
    paint: () => void,
    onTiles?: () => void
  ) {
    ctx.save();
    ctx.transform(HALF_W, HALF_H, -HALF_W, HALF_H, 0, 0);
    ctx.clip(where);
    onTiles?.();
    // Back to the pixels of the map
    ctx.transform(
      0.5 / HALF_W,
      -0.5 / HALF_W,
      0.5 / HALF_H,
      0.5 / HALF_H,
      0,
      0
    );
    paint();
    ctx.restore();
  }

  // The shadows of everything that stands on the map, in themes with
  // sunlight. They are all drawn into one picture, which is then laid over
  // the ground: where two shadows fall on the same spot, it isn't darker
  // than in one. The edges of the shadows in it are then spread out a
  // little, as far on the map from near as from far away.
  private drawShadows(
    ctx: Ctx,
    viewport: Viewport,
    camera: Camera,
    bounds: Bounds,
    items: DynamicItem[],
    drawOn: (ctx: Ctx) => void,
    cleared: (tile: number) => boolean,
    secondary: boolean
  ) {
    const { width, height, dpr } = viewport;
    const { zoom } = camera;
    const view = secondary ? 1 : 0;
    const picture = (this.shadows[view] ??= this.createCanvas(1, 1));
    const soft = (this.softShadows[view] ??= this.createCanvas(1, 1));
    const detail = Math.min(1, SHADOW_SPREAD / (SHADOW_SOFT * zoom));
    const pictureWidth = Math.ceil(width * detail);
    const pictureHeight = Math.ceil(height * detail);
    if (pictureWidth < 1 || pictureHeight < 1) {
      return;
    }
    for (const canvas of [picture, soft]) {
      if (canvas.width !== pictureWidth || canvas.height !== pictureHeight) {
        canvas.width = pictureWidth;
        canvas.height = pictureHeight;
      }
    }
    const onto = picture.getContext("2d");
    const softened = soft.getContext("2d");
    const unseen = (this.unseen ??= this.createCanvas(1, 1).getContext("2d"));
    if (!onto || !softened || !unseen) {
      return;
    }
    onto.setTransform(1, 0, 0, 1, 0, 0);
    onto.clearRect(0, 0, pictureWidth, pictureHeight);
    onto.setTransform(
      detail * zoom,
      0,
      0,
      detail * zoom,
      detail * (width / 2 - camera.x * zoom),
      detail * (height / 2 - camera.y * zoom)
    );

    // Buildings and trees have a picture of their shadow
    for (const item of this.statics) {
      const { sprite } = item;
      if (
        item.x > bounds.right ||
        item.y > bounds.bottom ||
        item.x + sprite.width + shadowReach(sprite) < bounds.left ||
        item.y + sprite.height + shadowDrop(sprite) < bounds.top ||
        cleared(item.tile)
      ) {
        continue;
      }
      const shadow = shadowImage(sprite, this.createCanvas, unseen);
      onto.drawImage(
        shadow,
        item.x,
        item.y,
        shadow.width / SHADOW_SCALE,
        shadow.height / SHADOW_SCALE
      );
    }
    // Everything else is drawn once more, as its shadow
    drawOn(unseen);
    castShadows(onto, () => {
      for (const item of items) {
        item.draw();
      }
    });
    drawOn(ctx);

    const radius = SHADOW_SOFT * zoom * detail;
    if (radius >= SHADOW_SHARP) {
      soften(softened, picture, radius);
    }
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = SHADOW_ALPHA;
    ctx.drawImage(
      radius >= SHADOW_SHARP ? soft : picture,
      0,
      0,
      pictureWidth / detail,
      pictureHeight / detail
    );
    ctx.restore();
  }

  private drawTerrain(
    ctx: Ctx,
    zoom: number,
    dpr: number,
    left: number,
    right: number,
    top: number,
    bottom: number
  ) {
    // The picture is only used where it is shown at its own size or smaller,
    // so the ground never looks blurry
    const { size } = this.world;
    const scale = Math.min(0.5 * dpr, FAR_PICTURE_WIDTH / (size * TILE_W));
    if (size > TERRAIN_CHUNK * 4 && zoom * dpr <= scale) {
      if (!this.farTerrain || this.farTerrainTheme !== currentTheme()) {
        this.farTerrain = this.paintTerrain(scale);
        this.farTerrainTheme = currentTheme();
      }
      ctx.drawImage(
        this.farTerrain,
        worldX(0, size),
        0,
        size * TILE_W,
        size * TILE_H
      );
      return;
    }
    this.drawTiles(ctx, zoom, left, right, top, bottom);
  }

  private drawTiles(
    ctx: Ctx,
    zoom: number,
    left: number,
    right: number,
    top: number,
    bottom: number
  ) {
    const visible = this.terrain.filter(
      (chunk) =>
        chunk.left < right &&
        chunk.right > left &&
        chunk.top < bottom &&
        chunk.bottom > top
    );
    for (const chunk of visible) {
      for (const { color, path } of chunk.ground) {
        ctx.fillStyle = ink(color);
        ctx.fill(path);
      }
    }
    ctx.save();
    ctx.globalAlpha = CROP_BAND_ALPHA;
    for (const chunk of visible) {
      for (const { color, path } of chunk.cropBands) {
        ctx.fillStyle = ink(color);
        ctx.fill(path);
      }
    }
    ctx.globalAlpha = CROP_STALK_ALPHA;
    ctx.lineWidth = Math.max(CROP_STALK_WIDTH, 0.85 / zoom);
    ctx.lineCap = "round";
    for (const chunk of visible) {
      for (const { color, path } of chunk.cropStalks) {
        ctx.strokeStyle = ink(color);
        ctx.stroke(path);
      }
    }
    ctx.globalAlpha = CROP_FURROW_ALPHA;
    ctx.lineWidth = Math.max(CROP_FURROW_WIDTH, 0.5 / zoom);
    ctx.lineCap = "butt";
    for (const chunk of visible) {
      for (const { color, path } of chunk.rows) {
        ctx.strokeStyle = ink(color);
        ctx.stroke(path);
      }
    }
    ctx.restore();
    // Both stay one pixel wide on screen. They go on top of all the ground,
    // as tiles are drawn a little over their edges.
    ctx.lineWidth = 1 / zoom;
    for (const chunk of visible) {
      ctx.strokeStyle = ink("rgba(255, 255, 255, 0.28)");
      ctx.stroke(chunk.ripples);
      ctx.strokeStyle = currentTheme().grid ?? ink("rgba(0, 0, 0, 0.06)");
      ctx.stroke(chunk.grid);
    }
  }

  private paintTerrain(scale: number) {
    const { size } = this.world;
    const canvas = this.createCanvas(
      Math.ceil(size * TILE_W * scale),
      Math.ceil(size * TILE_H * scale)
    );
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.setTransform(scale, 0, 0, scale, -worldX(0, size) * scale, 0);
      this.drawTiles(ctx, scale, -Infinity, Infinity, -Infinity, Infinity);
    }
    return canvas;
  }

  private rebuildTracks(network: Network) {
    const { size } = this.world;
    this.trackNetwork = network;
    this.roadPath = new Path2D();
    this.roadLinePath = new Path2D();
    this.roadBridgePath = new Path2D();
    this.railPath = new Path2D();
    this.railBridgePath = new Path2D();
    this.signalArrowPath = new Path2D();
    this.canalPath = new Path2D();
    this.canalWallPath = new Path2D();
    this.canalBankPath = new Path2D();

    const isLand = (x: number, y: number) =>
      x >= 0 && y >= 0 && x < size && y < size && !network.water[y * size + x];

    // The road that a garage faces has a turning to it. For each tile of
    // road, the sides that it has one on.
    const drives = new Map<number, number>();
    for (const [tile, depot] of network.depots) {
      const exit = neighbor(size, tile, depot.side);
      if (
        depot.kind === "road" &&
        exit >= 0 &&
        network.road[exit] &&
        !network.bridges.has(exit)
      ) {
        drives.set(exit, (drives.get(exit) ?? 0) | opposite(depot.side));
      }
    }

    for (let tile = 0; tile < size * size; tile++) {
      const x = tile % size;
      const y = Math.floor(tile / size);
      const onWater = network.water[tile] === 1;

      if (network.canal[tile]) {
        // Canals are dug into the ground: the banks on the far side show
        // their wall, and every bank gets a stone edge. Where a canal meets
        // other water, it is drawn a little past the edge of its tile, to
        // cover the rim of the ground under it.
        const bank = (x0: number, y0: number, x1: number, y1: number) => {
          this.canalBankPath.moveTo(x0, y0);
          this.canalBankPath.lineTo(x1, y1);
        };
        let x0 = x - CANAL_OVERLAP;
        let y0 = y - CANAL_OVERLAP;
        let x1 = x + 1 + CANAL_OVERLAP;
        let y1 = y + 1 + CANAL_OVERLAP;
        if (isLand(x, y - 1)) {
          y0 = y;
          this.canalWallPath.rect(x, y, 1, CANAL_WALL);
          bank(x, y, x + 1, y);
        }
        if (isLand(x - 1, y)) {
          x0 = x;
          this.canalWallPath.rect(x, y, CANAL_WALL, 1);
          bank(x, y, x, y + 1);
        }
        if (isLand(x + 1, y)) {
          x1 = x + 1;
          bank(x + 1, y, x + 1, y + 1);
        }
        if (isLand(x, y + 1)) {
          y1 = y + 1;
          bank(x, y + 1, x + 1, y + 1);
        }
        this.canalPath.rect(x0, y0, x1 - x0, y1 - y0);
      }

      // The road or railway on a ramp is drawn with its bridge
      const ramp = network.bridges.get(tile)?.low !== undefined;
      if (network.road[tile] && !ramp) {
        const mask = roadSides(network, tile) | (drives.get(tile) ?? 0);
        if (addTrackTile(this.roadPath, x, y, mask)) {
          addTrackTile(this.roadLinePath, x, y, mask);
        }
        if (onWater) {
          addTrackTile(this.roadBridgePath, x, y, mask);
        }
      }
      if (network.rail[tile] && !ramp) {
        // Railways only join where they were built to
        const track = network.track[tile];
        addRailTile(this.railPath, x, y, track);
        if (onWater) {
          addRailTile(this.railBridgePath, x, y, track);
        }
      }
    }

    // The track that runs from the railway into each engine shed, up to
    // its doors, and the drive from the road into each garage. A garage
    // that no road runs past keeps a drive that ends at the edge of its
    // tile.
    for (const [tile, depot] of network.depots) {
      const exit = neighbor(size, tile, depot.side);
      const x = tile % size;
      const y = Math.floor(tile / size);
      if (depot.kind === "rail" && exit >= 0 && network.rail[exit]) {
        addRailTile(this.railPath, x, y, stubAt(depot.side));
      }
      if (depot.kind === "road") {
        const [dx, dy] = EDGE_OFFSETS[depot.side];
        const reach = exit >= 0 && drives.has(exit) ? 1 : DRIVE_END;
        this.roadPath.moveTo(x + 0.5, y + 0.5);
        this.roadPath.lineTo(x + 0.5 + dx * reach, y + 0.5 + dy * reach);
      }
    }

    for (const [tile, signal] of network.signals) {
      for (const side of DIRECTIONS) {
        if (signal.side & side) {
          const place = signalPlace(network, tile, side);
          addSignalArrow(
            this.signalArrowPath,
            place.x,
            place.y,
            place.dx,
            place.dy
          );
        }
      }
    }
  }

  // Canals are part of the ground, like the water they are filled with
  private drawCanals(
    ctx: Ctx,
    network: Network,
    // In themes that have that: paints what moves on the water, over all
    // that is on screen, and the shallows along the banks, on the grid of
    // tiles
    effects: { water: () => void; shallows: () => void } | null
  ) {
    if (this.trackNetwork !== network) {
      this.rebuildTracks(network);
    }
    ctx.save();
    ctx.transform(HALF_W, HALF_H, -HALF_W, HALF_H, 0, 0);
    ctx.fillStyle = ink(LOOKS[this.world.climate].water);
    ctx.fill(this.canalPath);
    ctx.restore();
    if (effects) {
      this.onWater(ctx, this.canalPath, effects.water, effects.shallows);
    }
    ctx.save();
    ctx.transform(HALF_W, HALF_H, -HALF_W, HALF_H, 0, 0);
    ctx.fillStyle = ink("#6f757c");
    ctx.fill(this.canalWallPath);
    ctx.lineWidth = 0.07;
    ctx.lineCap = "square";
    ctx.strokeStyle = ink("#b4b9bf");
    ctx.stroke(this.canalBankPath);
    ctx.restore();
  }

  private drawTracks(ctx: Ctx, network: Network) {
    if (this.trackNetwork !== network) {
      this.rebuildTracks(network);
    }

    // Tracks are stroked in tile coordinates, under the same transform that
    // lays tiles out on screen. Widths, corners, sleepers and lane markings
    // then get foreshortened like the ground they sit on, instead of looking
    // like lines of constant thickness drawn over the map.
    const stroke = (
      path: Path2D,
      width: number,
      color: string,
      dash?: number[],
      // How far the layer is pushed down the screen, in pixels
      drop = 0
    ) => {
      ctx.save();
      ctx.translate(0, drop);
      ctx.transform(HALF_W, HALF_H, -HALF_W, HALF_H, 0, 0);
      ctx.lineWidth = width;
      ctx.strokeStyle = ink(color);
      ctx.lineJoin = "round";
      ctx.lineCap = dash ? "butt" : "round";
      ctx.setLineDash(dash ?? []);
      // Start on half a gap, so dashes are spaced evenly from tile to tile
      ctx.lineDashOffset = dash ? -dash[1] / 2 : 0;
      ctx.stroke(path);
      ctx.restore();
    };

    // The sides of bridge decks, peeking out below the tracks
    stroke(this.roadBridgePath, 0.58, "#3b4047", undefined, 6);
    stroke(this.railBridgePath, 0.52, "#4a443b", undefined, 6);

    // Roads: a verge that drops away on the side facing the camera, the
    // road itself, and a dashed centerline
    stroke(this.roadPath, 0.6, "rgba(40, 52, 30, 0.45)", undefined, 1.5);
    for (const [width, color, dash] of ROAD_STROKES) {
      stroke(this.roadPath, width, color, dash);
    }
    stroke(this.roadLinePath, ...ROAD_LINE);

    stroke(this.railPath, 0.54, "rgba(40, 36, 26, 0.5)", undefined, 2);
    for (const [width, color, dash] of RAIL_STROKES) {
      stroke(this.railPath, width, color, dash);
    }

    // The arrows at signals, painted over the track
    ctx.save();
    ctx.transform(HALF_W, HALF_H, -HALF_W, HALF_H, 0, 0);
    ctx.lineJoin = "round";
    ctx.lineWidth = 0.035;
    ctx.strokeStyle = ink("#2c2f34");
    ctx.stroke(this.signalArrowPath);
    ctx.fillStyle = ink("#ffe45c");
    ctx.fill(this.signalArrowPath);
    ctx.restore();
  }

  private drawStationPads(ctx: Ctx, scene: Scene) {
    const { size } = this.world;
    for (const [key, station] of scene.stations) {
      const tile = Number(key);
      const x = tile % size;
      const y = Math.floor(tile / size);
      const color = scene.companies.get(station.owner)?.color ?? "#888888";
      ctx.lineWidth = 2;
      ctx.strokeStyle = ink(color);
      if (station.kind === "rail") {
        // The tiles of a platform make one long pad: where the platform
        // goes on, there is no edge, and the pad runs a little into the
        // next tile so that no gap shows
        const { alongX, before, after } = platformAt(scene, size, tile);
        const edge = 1 / HALF_H;
        const from = before ? -0.02 : edge;
        const to = after ? 1.02 : 1 - edge;
        const corner = (along: number, across: number) =>
          alongX
            ? ([x + along, y + across] as const)
            : ([x + across, y + along] as const);
        const line = (path: (readonly [number, number])[]) =>
          path.forEach(([cornerX, cornerY], index) =>
            index === 0
              ? ctx.moveTo(worldX(cornerX, cornerY), worldY(cornerX, cornerY))
              : ctx.lineTo(worldX(cornerX, cornerY), worldY(cornerX, cornerY))
          );
        const corners = [
          corner(from, edge),
          corner(to, edge),
          corner(to, 1 - edge),
          corner(from, 1 - edge),
        ];
        ctx.beginPath();
        line(corners);
        ctx.fillStyle = ink("#c9c3b6");
        ctx.fill();
        ctx.beginPath();
        line([corners[0], corners[1]]);
        line([corners[3], corners[2]]);
        if (!before) {
          line([corners[0], corners[3]]);
        }
        if (!after) {
          line([corners[1], corners[2]]);
        }
        ctx.stroke();
        continue;
      }
      if (station.kind === "air") {
        const [column, row, turns] = this.airportPlace(scene, tile);
        drawAirportTile(ctx, x, y, column, row, color, true, turns);
        continue;
      }
      tileDiamond(ctx, x, y, 1);
      // Docks are out on the water: only their berth is marked
      ctx.fillStyle = ink(
        station.kind === "water" ? "rgba(255, 255, 255, 0.2)" : "#c9c3b6"
      );
      ctx.fill();
      ctx.stroke();
    }
    // A pair of parallel platforms makes one island between its tracks.
    // Draw each shared platform once, after the individual pads.
    for (const [key, station] of scene.stations) {
      if (station.kind !== "rail") {
        continue;
      }
      const tile = Number(key);
      const { alongX, before, after } = platformAt(scene, size, tile);
      const side = platformPairSide(scene, size, tile, alongX);
      const other = side === null ? -1 : neighbor(size, tile, side);
      if (side === null || tile > other || before) {
        continue;
      }
      const across = alongX ? NORTH | SOUTH : EAST | WEST;
      const trackSides =
        sidesOf(scene.network.track[tile]) |
        sidesOf(scene.network.track[other]);
      if (trackSides & across) {
        continue;
      }

      // Draw a whole straight run as one slab so it has no seams between
      // station tiles. Keep the island platform inset from both ends.
      let endTile = tile;
      let currentTile = tile;
      let currentOther = other;
      let continues = after;
      while (continues) {
        const direction = alongX ? EAST : SOUTH;
        const nextTile = neighbor(size, currentTile, direction);
        const nextOther = neighbor(size, currentOther, direction);
        const nextStation =
          nextTile >= 0 ? scene.stations.get(String(nextTile)) : undefined;
        const nextOtherStation =
          nextOther >= 0 ? scene.stations.get(String(nextOther)) : undefined;
        if (
          nextStation?.kind !== "rail" ||
          nextStation.owner !== station.owner ||
          nextOtherStation?.kind !== "rail" ||
          nextOtherStation.owner !== station.owner
        ) {
          break;
        }
        const next = platformAt(scene, size, nextTile);
        const nextSide = platformPairSide(scene, size, nextTile, alongX);
        const nextMask =
          sidesOf(scene.network.track[nextTile]) |
          sidesOf(scene.network.track[nextOther]);
        if (
          !next.before ||
          next.alongX !== alongX ||
          nextSide !== side ||
          nextMask & across
        ) {
          break;
        }
        endTile = nextTile;
        currentTile = nextTile;
        currentOther = nextOther;
        continues = next.after;
      }
      drawIslandPlatform(
        ctx,
        tile % size,
        Math.floor(tile / size),
        endTile % size,
        Math.floor(endTile / size),
        alongX,
        side
      );
    }
    // The ground in front of a hangar is part of its airport
    for (const [tile, depot] of scene.network.depots) {
      if (depot.kind === "air") {
        const color = scene.companies.get(depot.owner)?.color ?? "#888888";
        drawAirportTile(
          ctx,
          tile % size,
          Math.floor(tile / size),
          AIRPORT_WIDTH - 1,
          0,
          color,
          true,
          hangarTurns(depot.side)
        );
      }
    }
  }

  // Where in its airport a tile is: its column and its row, and how many
  // quarter turns the airport is turned
  private airportPlace(scene: Scene, tile: number) {
    const { size } = this.world;
    const station = groupStations(scene.stations, size).at(tile);
    const airport = station ? airportOf(size, station.tiles) : null;
    const index = airport?.tiles.indexOf(tile) ?? 0;
    return [
      index % AIRPORT_WIDTH,
      Math.floor(index / AIRPORT_WIDTH),
      airport?.turns ?? 0,
    ] as const;
  }

  // The tiles of all airports. Trees don't show there.
  private airportTiles(stations: Scene["stations"]) {
    if (this.airportsOf !== stations) {
      this.airportsOf = stations;
      this.airports = new Set();
      for (const [key, station] of stations) {
        if (station.kind === "air") {
          this.airports.add(Number(key));
        }
      }
    }
    return this.airports;
  }

  private collectDynamics(first: Ctx, scene: Scene, now: number) {
    const { size } = this.world;
    // Everything is drawn on this canvas, at the time that it is drawn:
    // `drawOn` changes it, for drawing it all a second time somewhere else
    let ctx = first;
    const drawOn = (next: Ctx) => {
      ctx = next;
    };
    const dynamics: DynamicItem[] = [];
    // Planes and their shadows, which are drawn behind what hides them
    const flying: Aloft[] = [];
    // Ships that are passing under a bridge: they are drawn before the
    // tracks, so that the bridge covers them
    const underBridges: DynamicItem[] = [];
    const colorOf = (owner: string) =>
      scene.companies.get(owner)?.color ?? "#888888";
    const isBridge = (x: number, y: number) => {
      const tile = Math.floor(y) * size + Math.floor(x);
      return scene.network.road[tile] === 1 || scene.network.rail[tile] === 1;
    };

    for (const [key, station] of scene.stations) {
      const tile = Number(key);
      const x = tile % size;
      const y = Math.floor(tile / size);
      if (station.kind === "water") {
        const side = this.shoreSide(scene.network.water, tile);
        const color = colorOf(station.owner);
        // A pier on the far side of the tile is behind a ship moored at the
        // dock, and one on the near side is in front of it
        const behind = side === NORTH || side === WEST;
        dynamics.push({
          depth: x + y + (behind ? 0.3 : 1.5),
          draw: () => drawDock(ctx, x, y, side, color),
        });
        continue;
      }
      const { kind } = station;
      const color = colorOf(station.owner);
      if (kind === "air") {
        const [column, row, turns] = this.airportPlace(scene, tile);
        if (row === 0) {
          dynamics.push({
            depth: x + y + 0.55,
            draw: () =>
              drawAirportTile(ctx, x, y, column, row, color, false, turns),
            block: { x, y, size: 1, top: AIRPORT_TOPS[column] },
          });
        }
        continue;
      }
      if (kind === "rail") {
        const { alongX, before, after } = platformAt(scene, size, tile);
        const pair = platformPairSide(scene, size, tile, alongX);
        dynamics.push({
          depth: x + y + 0.55,
          draw: () =>
            drawPlatform(
              ctx,
              x,
              y,
              alongX,
              before,
              after,
              color,
              pair === null ? null : opposite(pair)
            ),
        });
        continue;
      }
      const mask = roadSides(scene.network, tile);
      const alongX = mask === 0 || (mask & (EAST | WEST)) !== 0;
      dynamics.push({
        depth: x + y + 0.55,
        draw: () => drawRoadStop(ctx, x, y, alongX, color),
      });
    }

    const { network } = scene;
    const { bridges } = network;
    for (const [tile, bridge] of bridges) {
      const x = tile % size;
      const y = Math.floor(tile / size);
      const pier = !network.road[tile] && !network.rail[tile];
      dynamics.push({
        depth: x + y + BRIDGE_DEPTH,
        draw: () => drawBridge(ctx, x, y, bridge, pier),
      });
    }
    // Where a vehicle is drawn among everything else: by how close to the
    // camera it is. One that is on a bridge comes right after the tiles of
    // the bridge that it is on, and one that is passing under a bridge
    // before those. `reach` is how far its ends are from its middle.
    const depthOf = (
      kind: Transport,
      x: number,
      y: number,
      dx: number,
      dy: number,
      reach: number
    ) => {
      let depth = x + y;
      if (bridges.size === 0) {
        return depth;
      }
      let onBridge = -1;
      for (const along of [-reach, 0, reach]) {
        const atX = x + dx * along;
        const atY = y + dy * along;
        const tileX = Math.floor(atX);
        const tileY = Math.floor(atY);
        const bridge = bridges.get(tileY * size + tileX);
        if (!bridge) {
          continue;
        }
        const bridgeDepth = tileX + tileY + BRIDGE_DEPTH;
        if (bridgeLift(network, kind, atX, atY, dx, dy) !== null) {
          // Keep depth continuous along a bridge so carriages on the same
          // tile don't tie and draw over one another.
          onBridge = Math.max(
            onBridge,
            atX + atY + BRIDGE_DEPTH + 0.005
          );
        } else if (bridge.low === undefined) {
          depth = Math.min(depth, bridgeDepth - 0.01);
        }
      }
      return onBridge >= 0 ? onBridge : depth;
    };
    // Draws a road vehicle or a carriage where a bridge holds it up: each of
    // its ends is as high as the bridge is under it. So on a ramp it tilts,
    // nose first as it comes onto it, and each carriage of a train by
    // itself. (dx, dy) is the way that the road or the track goes.
    const lifted = (
      kind: Transport,
      x: number,
      y: number,
      dx: number,
      dy: number,
      draw: () => void
    ) => {
      const heightAt = (ahead: number) =>
        bridgeLift(network, kind, x + dx * ahead, y + dy * ahead, dx, dy) ?? 0;
      const front = heightAt(AXLE_REACH);
      const back = heightAt(-AXLE_REACH);
      if (front === 0 && back === 0) {
        return draw;
      }
      const rise = (front - back) / (2 * AXLE_REACH);
      return () => {
        ctx.save();
        ctx.translate(0, -(front + back) / 2);
        onSlope(x, y, dx, dy, rise, draw);
        ctx.restore();
      };
    };

    for (const [tile, depot] of scene.network.depots) {
      const x = tile % size;
      const y = Math.floor(tile / size);
      const color = colorOf(depot.owner);
      const { kind, side } = depot;
      dynamics.push({
        depth: x + y + 1,
        draw: () =>
          kind === "air"
            ? drawHangar(ctx, x, y, color, hangarTurns(side))
            : drawDepot(ctx, x, y, kind, side, color),
        block: {
          x,
          y,
          size: 1,
          top: kind === "air" ? HANGAR_TOP : DEPOT_LOOKS[kind].height + 6,
        },
      });
    }

    const green = greenSignals(scene.network, scene.vehicles.values(), now);
    for (const [tile, signal] of scene.network.signals) {
      // A block signal that faces both ways has a light for each
      for (const side of DIRECTIONS) {
        if (!(signal.side & side)) {
          continue;
        }
        // Beside the track, on the right of a train that comes up to it
        const { dx, dy, ...place } = signalPlace(scene.network, tile, side);
        const x = place.x - dy * SIGNAL_OFFSET;
        const y = place.y + dx * SIGNAL_OFFSET;
        const lit = green.has(signalKey(tile, side));
        dynamics.push({
          depth: x + y + 0.2,
          draw: () => drawSignal(ctx, x, y, dx, dy, signal.kind, lit),
        });
      }
    }

    const isNarrow = (tile: number) =>
      !hasShipLanes(scene.network, tile) ||
      scene.stations.get(String(tile))?.kind === "water";

    const isOpen = (tile: number) =>
      isOpenWater(
        scene.network,
        tile,
        (at) => scene.stations.get(String(at))?.kind === "water"
      );

    const point: PathPoint = { x: 0, y: 0, dx: 1, dy: 0 };
    const lifts = planeLifts(scene.vehicles, size, now);
    // Where each ship that goes round another one is, and a moment later,
    // which tells how far it has turned out of its course
    const swerves = shipSwerves(scene.vehicles, size, now, isOpen);
    const swervesSoon =
      swerves.size > 0
        ? shipSwerves(scene.vehicles, size, now + SWERVE_MS, isOpen)
        : swerves;
    const { sunlight } = currentTheme();
    for (const [id, vehicle] of scene.vehicles) {
      const wreck = vehicle.status === "wreck";
      const color = wreck ? "#3a3632" : colorOf(vehicle.owner);
      const head = headDistance(vehicle, now);
      const model = modelOf(vehicle).id;
      // A route with both passengers and freight gets a vehicle for both:
      // a train pulls a coach and freight wagons, and a road vehicle or a
      // ship looks like whatever it is carrying at the moment
      const route = this.routeCargo(id, vehicle, scene.stations);
      const cargo =
        loadOf(vehicle).find((each) => each.cargo !== "passengers")?.cargo ??
        null;
      const passengers = route.passengers && (!route.freight || cargo === null);

      if (vehicle.kind === "air") {
        if (isInside(vehicle, head)) {
          continue;
        }
        planePoint(vehicle, size, head, point);
        const { x, y, dx, dy } = point;
        const height = altitudeAt(vehicle, head) + (lifts.get(id) ?? 0);
        // The propellers stop while a plane is at its stand, and start again
        // before it leaves
        const sinceArrival = now - (vehicle.departAt - LOAD_MS);
        const untilDeparture = vehicle.departAt - now;
        const spin =
          vehicle.status === "run"
            ? 1
            : vehicle.status === "dock"
              ? Math.max(
                  0,
                  1 - Math.min(sinceArrival, untilDeparture) / PROP_MS
                )
              : 0;
        // Where the sun shines, a plane casts the shadow of its shape, like
        // everything else
        if (!sunlight) {
          flying.push({
            depth: x + y,
            x,
            y,
            height: 0,
            draw: () => drawPlaneShadow(ctx, x, y, height, model),
          });
        }
        flying.push({
          depth: x + y + 0.6,
          x,
          y,
          height,
          draw: () =>
            drawPlane(
              ctx,
              x,
              y,
              dx,
              dy,
              height,
              color,
              model,
              now / 1000,
              spin
            ),
        });
        continue;
      }

      if (vehicle.kind !== "rail") {
        if (isInside(vehicle, head)) {
          continue;
        }
        if (vehicle.kind === "water") {
          shipPoint(vehicle.path, size, head, point);
        } else {
          pointOnPath(vehicle.path, size, head, point);
        }
        let { dx, dy } = point;

        if (vehicle.kind === "water") {
          // Ships keep to the right, like road vehicles do, on open water
          // and in a canal. A dock and the place where canals meet only
          // have room for one, in the middle.
          const index = Math.floor(head);
          const last = vehicle.path.length - 1;
          const lane = (at: number) =>
            isNarrow(vehicle.path[Math.min(last, at)]) ? 0 : SHIP_LANE;
          const along = head - index;
          // Further to the right still while it goes round another ship
          const swerve = swerves.get(id) ?? 0;
          const offset =
            lane(index) * (1 - along) + lane(index + 1) * along + swerve;
          const x = point.x - dy * offset;
          const y = point.y + dx * offset;
          const soon = swervesSoon.get(id) ?? 0;
          if (soon !== swerve) {
            // It points the way it is going: out of its lane, or back in
            const ahead = groundBetween(
              vehicle,
              head,
              headDistance(vehicle, now + SWERVE_MS)
            );
            const turn = Math.max(
              -0.6,
              Math.min(0.6, (soon - swerve) / Math.max(ahead, SWERVE_MS / 4000))
            );
            const length = Math.hypot(1, turn);
            [dx, dy] = [(dx - dy * turn) / length, (dy + dx * turn) / length];
          }
          const half = SHIP_LENGTH * 0.5 * (SHIP_SIZES[model] ?? 1);
          const under =
            isBridge(x, y) ||
            isBridge(x + dx * half, y + dy * half) ||
            isBridge(x - dx * half, y - dy * half);
          (under ? underBridges : dynamics).push({
            depth: depthOf("water", x, y, dx, dy, SHIP_LENGTH * 0.5),
            draw: () =>
              drawShip(ctx, x, y, dx, dy, color, passengers, cargo, model),
          });
          continue;
        }

        // Keep to the right, so vehicles going opposite ways don't overlap
        const x = point.x - dy * 0.11;
        const y = point.y + dx * 0.11;
        dynamics.push({
          depth: depthOf("road", x, y, dx, dy, 0.25),
          draw: lifted("road", x, y, dx, dy, () =>
            drawRoadVehicle(ctx, x, y, dx, dy, color, passengers, cargo, model)
          ),
        });
        continue;
      }

      const shed = scene.network.depots.has(vehicle.path[0]);
      for (let car = 0; car <= vehicle.cars; car++) {
        const distance = along(vehicle, head, -car * CAR_GAP);
        // The carriages of a new train follow it out of its shed, also when
        // the train is at its first station before they are all out. One
        // that has no track to be on isn't out yet either.
        if (isInside(vehicle, distance) || distance < (shed ? 0.5 : -0.01)) {
          break;
        }
        pointOnPath(vehicle.path, size, Math.max(0, distance), point, true);
        let { x, y, dx, dy } = point;
        if (wreck) {
          // What is left of it lies across the track
          const turn =
            ((hashInt(car * 31 + vehicle.path.length) % 100) - 50) / 45;
          const cos = Math.cos(turn);
          const sin = Math.sin(turn);
          [dx, dy] = [dx * cos - dy * sin, dx * sin + dy * cos];
          x += Math.sin(turn * 7) * 0.08;
          y += Math.cos(turn * 5) * 0.08;
        }
        const smoke = wreck && car % 2 === 0 ? now / 1000 + car : null;
        dynamics.push({
          depth: depthOf("rail", x, y, point.dx, point.dy, 0.3),
          draw: lifted("rail", point.x, point.y, point.dx, point.dy, () => {
            drawTrainCar(
              ctx,
              x,
              y,
              dx,
              dy,
              color,
              model,
              car === 0 ? "engine" : car === vehicle.cars ? "last" : "carriage",
              !wreck && route.passengers && (!route.freight || car === 1),
              wreck ? null : cargo
            );
            if (smoke !== null) {
              drawSmoke(ctx, x, y, smoke);
            }
          }),
        });
      }
    }

    dynamics.sort((a, b) => a.depth - b.depth);
    flying.sort((a, b) => a.depth - b.depth);
    return { dynamics, underBridges, flying, drawOn };
  }

  // Which side of a water tile the land is on. A dock's pier goes there.
  private shoreSide(water: Uint8Array, tile: number) {
    const { size } = this.world;
    const x = tile % size;
    const y = Math.floor(tile / size);
    if (y > 0 && !water[tile - size]) {
      return NORTH;
    }
    if (x > 0 && !water[tile - 1]) {
      return WEST;
    }
    if (x < size - 1 && !water[tile + 1]) {
      return EAST;
    }
    return SOUTH;
  }

  // Whether a vehicle's route has passengers to carry, freight, or both
  private routeCargo(
    id: string,
    vehicle: Vehicle,
    stations: ReadonlyMap<string, StationData>
  ) {
    if (this.routeStations !== stations) {
      // A station that was made bigger can serve more
      this.routeStations = stations;
      this.routes.clear();
    }
    let route = this.routes.get(id);
    if (!route) {
      const grouped = groupStations(stations, this.world.size);
      const [from, to] = vehicle.stops.map(
        (stop) => grouped.at(stop)?.tiles ?? Number(stop)
      );
      const kinds = [
        ...cargoBetween(this.world, from, to),
        ...cargoBetween(this.world, to, from),
      ];
      route = {
        passengers: kinds.includes("passengers"),
        freight: kinds.some((cargo) => cargo !== "passengers"),
      };
      this.routes.set(id, route);
    }
    return route;
  }

  private drawOverlays(ctx: Ctx, scene: Scene, zoom: number) {
    const { size } = this.world;
    const outline = (
      tile: number,
      color: string,
      width: number,
      fill?: string
    ) => {
      tileDiamond(ctx, tile % size, Math.floor(tile / size));
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fill();
      }
      ctx.lineWidth = width / zoom;
      ctx.strokeStyle = color;
      ctx.stroke();
    };

    // Everything within reach of a station, whatever shape it has
    const catchment = (
      tiles: readonly number[],
      reachOf: (tile: number) => number
    ) => {
      const covered = new Set<number>();
      for (const tile of tiles) {
        const reach = reachOf(tile);
        const x = tile % size;
        const y = Math.floor(tile / size);
        for (let ty = Math.max(0, y - reach); ty <= y + reach; ty++) {
          for (let tx = Math.max(0, x - reach); tx <= x + reach; tx++) {
            if (tx < size && ty < size) {
              covered.add(ty * size + tx);
            }
          }
        }
      }
      const area = new Path2D();
      const edge = new Path2D();
      const has = (x: number, y: number) =>
        x >= 0 && y >= 0 && x < size && y < size && covered.has(y * size + x);
      const line = (x0: number, y0: number, x1: number, y1: number) => {
        edge.moveTo(worldX(x0, y0), worldY(x0, y0));
        edge.lineTo(worldX(x1, y1), worldY(x1, y1));
      };
      for (const tile of covered) {
        const x = tile % size;
        const y = Math.floor(tile / size);
        area.moveTo(worldX(x, y), worldY(x, y));
        area.lineTo(worldX(x + 1, y), worldY(x + 1, y));
        area.lineTo(worldX(x + 1, y + 1), worldY(x + 1, y + 1));
        area.lineTo(worldX(x, y + 1), worldY(x, y + 1));
        area.closePath();
        if (!has(x, y - 1)) {
          line(x, y, x + 1, y);
        }
        if (!has(x, y + 1)) {
          line(x, y + 1, x + 1, y + 1);
        }
        if (!has(x - 1, y)) {
          line(x, y, x, y + 1);
        }
        if (!has(x + 1, y)) {
          line(x + 1, y, x + 1, y + 1);
        }
      }
      ctx.fillStyle = "rgba(255, 255, 255, 0.14)";
      ctx.fill(area);
      ctx.setLineDash([6 / zoom, 5 / zoom]);
      ctx.lineWidth = 1.5 / zoom;
      ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
      ctx.stroke(edge);
      ctx.setLineDash([]);
    };

    const stations = groupStations(scene.stations, size);
    const selected =
      scene.selectedStation !== null
        ? stations.at(scene.selectedStation)
        : undefined;
    if (selected) {
      catchment(selected.tiles, (tile) => catchmentOf(this.world, tile));
      for (const tile of selected.tiles) {
        outline(tile, "#ffffff", 2.5);
      }
    }
    if (scene.selectedDepot !== null) {
      outline(scene.selectedDepot, "#ffffff", 2.5);
    }

    const placing =
      scene.tool === "water-station" ||
      scene.tool === "road-station" ||
      scene.tool === "rail-station" ||
      scene.tool === "air-station";
    if (placing && (scene.preview || scene.hover !== null)) {
      // A dock on a canal reaches as far as any other station
      const tiles = scene.preview?.tiles ?? [scene.hover ?? 0];
      const hangar = scene.tool === "air-station" ? hangarOf(tiles) : -1;
      catchment(
        tiles.filter((tile) => tile !== hangar),
        (tile) =>
          scene.tool === "water-station" && !scene.network.canal[tile]
            ? DOCK_CATCHMENT
            : CATCHMENT
      );
    }

    if (scene.preview?.line && scene.preview.tiles.length > 1) {
      const { tiles, bad } = scene.preview;
      // Through each tile from the edge that it shares with the tile
      // before to the one that it shares with the tile after, and from
      // and to the middle of the tiles at the two ends
      const middle = (index: number, other: number) => {
        const a = tiles[index];
        const b = tiles[Math.max(0, Math.min(tiles.length - 1, other))];
        const x = ((a % size) + (b % size)) / 2 + 0.5;
        const y = (Math.floor(a / size) + Math.floor(b / size)) / 2 + 0.5;
        return [worldX(x, y), worldY(x, y)] as const;
      };
      ctx.lineJoin = "round";
      let index = 0;
      while (index < tiles.length) {
        const wrong = bad.has(tiles[index]);
        ctx.beginPath();
        ctx.moveTo(...middle(index, index - 1));
        while (index < tiles.length && bad.has(tiles[index]) === wrong) {
          ctx.lineTo(...middle(index, index + 1));
          index++;
        }
        ctx.lineWidth = TILE_H * 0.44 + 2 / zoom;
        ctx.strokeStyle = wrong
          ? "rgba(185, 28, 28, 0.9)"
          : "rgba(21, 128, 61, 0.9)";
        ctx.stroke();
        ctx.lineWidth = TILE_H * 0.44;
        ctx.strokeStyle = wrong ? "#f58a8a" : "#93ecaf";
        ctx.stroke();
      }
      ctx.lineJoin = "miter";
    } else if (scene.preview) {
      for (const tile of scene.preview.tiles) {
        const bad =
          scene.preview.tone === "remove" || scene.preview.bad.has(tile);
        outline(
          tile,
          bad ? "rgba(185, 28, 28, 0.9)" : "rgba(21, 128, 61, 0.9)",
          1,
          bad ? "rgba(239, 68, 68, 0.45)" : "rgba(74, 222, 128, 0.5)"
        );
      }
      const { tiles } = scene.preview;
      if (
        scene.tool === "air-station" &&
        tiles.length === AIRPORT_WIDTH * AIRPORT_DEPTH
      ) {
        // Which way the airport would stand: its runway and its hangar
        const runway = runwayOf(tiles);
        const end = (index: number, beyond: number) => {
          const tile = runway[index];
          const other = runway[index === 0 ? 1 : index - 1];
          const x = (tile % size) + 0.5 + ((tile - other) % size) * beyond;
          const y =
            Math.floor(tile / size) +
            0.5 +
            Math.round((tile - other) / size) * beyond;
          return [worldX(x, y), worldY(x, y)] as const;
        };
        ctx.beginPath();
        ctx.moveTo(...end(0, 0.35));
        ctx.lineTo(...end(runway.length - 1, 0.35));
        ctx.lineWidth = TILE_H * 0.5;
        ctx.strokeStyle = "rgba(38, 44, 52, 0.7)";
        ctx.stroke();
        ctx.setLineDash([TILE_H * 0.3, TILE_H * 0.3]);
        ctx.lineWidth = TILE_H * 0.06;
        ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
        ctx.stroke();
        ctx.setLineDash([]);
        const hangar = hangarOf(tiles);
        tileDiamond(
          ctx,
          hangar % size,
          Math.floor(hangar / size),
          TILE_H * 0.2
        );
        ctx.fillStyle = "rgba(38, 44, 52, 0.7)";
        ctx.fill();
      }
    }

    const routeFrom =
      scene.routeFrom !== null ? stations.at(scene.routeFrom) : undefined;
    if (routeFrom) {
      const color =
        scene.companies.get(scene.myCompany ?? "")?.color ?? "#ffffff";
      for (const tile of routeFrom.tiles) {
        outline(tile, color, 3.5, "rgba(255, 255, 255, 0.35)");
      }
      const target =
        scene.hover !== null ? stations.at(scene.hover) : undefined;
      if (
        scene.hover !== null &&
        target &&
        target.id !== routeFrom.id &&
        target.owner === scene.myCompany
      ) {
        const from = routeFrom.tile;
        const to = scene.hover;
        ctx.beginPath();
        ctx.moveTo(
          worldX((from % size) + 0.5, Math.floor(from / size) + 0.5),
          worldY((from % size) + 0.5, Math.floor(from / size) + 0.5)
        );
        ctx.lineTo(
          worldX((to % size) + 0.5, Math.floor(to / size) + 0.5),
          worldY((to % size) + 0.5, Math.floor(to / size) + 0.5)
        );
        ctx.setLineDash([8 / zoom, 6 / zoom]);
        ctx.lineWidth = 2.5 / zoom;
        ctx.strokeStyle = "#ffffff";
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    for (const cursor of scene.cursors) {
      const x = Math.floor(cursor.x);
      const y = Math.floor(cursor.y);
      if (x >= 0 && y >= 0 && x < size && y < size) {
        outline(y * size + x, cursor.color, 2.5);
      }
    }

    if (scene.hover !== null) {
      outline(
        scene.hover,
        scene.tool === "bulldoze" ? "#ef4444" : "#ffffff",
        2,
        "rgba(255, 255, 255, 0.18)"
      );
      if (scene.facing) {
        // From the middle of the tile to the side that the depot's doors
        // would be on
        const x = (scene.hover % size) + 0.5;
        const y = Math.floor(scene.hover / size) + 0.5;
        const dx =
          scene.facing === EAST ? 0.5 : scene.facing === WEST ? -0.5 : 0;
        const dy =
          scene.facing === SOUTH ? 0.5 : scene.facing === NORTH ? -0.5 : 0;
        ctx.beginPath();
        ctx.moveTo(worldX(x, y), worldY(x, y));
        ctx.lineTo(worldX(x + dx, y + dy), worldY(x + dx, y + dy));
        ctx.lineCap = "round";
        ctx.lineWidth = TILE_H * 0.22;
        ctx.strokeStyle = "#ffffff";
        ctx.stroke();
        ctx.lineCap = "butt";
      }
    }
  }

  private drawLabels(
    ctx: Ctx,
    scene: Scene,
    zoom: number,
    screenX: (wx: number) => number,
    screenY: (wy: number) => number,
    now: number,
    // The same moment on the game clock, which is what vehicles go by
    time: number
  ) {
    const { size } = this.world;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";

    const text = (
      value: string,
      x: number,
      y: number,
      fontSize: number,
      color = "#ffffff"
    ) => {
      ctx.font = `600 ${fontSize}px ${this.fontFamily}`;
      ctx.lineWidth = 3;
      ctx.strokeStyle = "rgba(15, 23, 42, 0.75)";
      ctx.strokeText(value, x, y);
      ctx.fillStyle = color;
      ctx.fillText(value, x, y);
    };

    for (const label of this.labels) {
      if (zoom >= label.minZoom) {
        text(
          label.text,
          screenX(worldX(label.x, label.y)),
          screenY(worldY(label.x, label.y) - label.z),
          label.size
        );
      }
    }

    // Town names, with their population. They can be clicked, so remember
    // where each one ends up on screen.
    const stats = townStats(this.world);
    this.townLabels = [];
    for (const town of this.world.towns) {
      const { population, tallest } = stats[town.id];
      const label = `${town.name} (${population.toLocaleString("en-US")})`;
      // The name floats above the town's skyline
      const height = TOWN_LABEL_HEIGHTS[tallest];
      const x = screenX(worldX(town.x + 0.5, town.y + 0.5));
      const y = screenY(worldY(town.x + 0.5, town.y + 0.5) - height);
      text(label, x, y, 14);
      this.townLabels.push({
        town: town.id,
        x,
        y,
        width: ctx.measureText(label).width,
      });
    }

    if (zoom >= 0.7) {
      // One sign for each station, over the middle of it
      for (const station of groupStations(scene.stations, size).all) {
        let x = 0;
        let y = 0;
        for (const tile of station.tiles) {
          x += ((tile % size) + 0.5) / station.tiles.length;
          y += (Math.floor(tile / size) + 0.5) / station.tiles.length;
        }
        const sx = screenX(worldX(x, y));
        const sy = screenY(worldY(x, y) - STATION_SIGN_HEIGHT);
        const color = scene.companies.get(station.owner)?.color ?? "#888888";
        ctx.font = `700 11px ${this.fontFamily}`;
        const width = Math.ceil(ctx.measureText(station.name).width) + 10;
        const left = Math.round(sx - width / 2);
        const top = Math.round(sy - 8);
        // A sign in the company's color, with a raised edge
        ctx.fillStyle = "#000000";
        ctx.fillRect(left - 1, top - 1, width + 2, 18);
        ctx.fillStyle = color;
        ctx.fillRect(left, top, width, 16);
        ctx.fillStyle = shade(color, 1.4);
        ctx.fillRect(left, top, width, 1);
        ctx.fillRect(left, top, 1, 16);
        ctx.fillStyle = shade(color, 0.7);
        ctx.fillRect(left, top + 15, width, 1);
        ctx.fillRect(left + width - 1, top, 1, 16);
        ctx.fillStyle = inkOn(color);
        ctx.fillText(station.name, left + width / 2, top + 8.5);
      }
    }

    // Vehicles: warnings for the ones without a route, a marker on the one
    // highlighted in the vehicle list, and income popups when they deliver
    this.trackDeliveries(scene, now);
    const point: PathPoint = { x: 0, y: 0, dx: 1, dy: 0 };
    for (const [id, vehicle] of scene.vehicles) {
      const stalled = vehicle.status === "lost";
      const highlighted = id === scene.highlightedVehicle;
      if (!stalled && !highlighted) {
        continue;
      }
      const lift =
        vehicle.kind === "air"
          ? planeLifts(scene.vehicles, size, time).get(id)
          : 0;
      vehiclePoint(vehicle, size, time, point, lift);
      const sx = screenX(worldX(point.x, point.y));
      const sy = screenY(worldY(point.x, point.y));
      if (highlighted) {
        ctx.beginPath();
        ctx.arc(sx, sy - 4 * zoom, 16, 0, Math.PI * 2);
        ctx.lineWidth = 3;
        ctx.strokeStyle = "#ffffff";
        ctx.stroke();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = "#171717";
        ctx.stroke();
      }
      if (stalled) {
        text("!", sx, sy - 14 * zoom - 8, 15, "#fca5a5");
      }
    }

    // Income floats up from the vehicle that earned it, in the same style as
    // the money that floats up from the cursor when a player spends some
    this.popups = this.popups.filter(
      (popup) => now - popup.startedAt < POPUP_MS
    );
    ctx.font = `700 14px ${MONEY_FONT}`;
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#000000";
    for (const popup of this.popups) {
      const progress = Math.max(0, (now - popup.startedAt) / POPUP_MS);
      const x = screenX(worldX(popup.x, popup.y));
      const y =
        screenY(worldY(popup.x, popup.y)) -
        12 * zoom -
        (1 - (1 - progress) ** 2) * POPUP_RISE;
      ctx.globalAlpha = 1 - progress ** 3;
      ctx.strokeText(popup.text, x, y);
      ctx.fillStyle = popup.color;
      ctx.fillText(popup.text, x, y);
    }
    ctx.globalAlpha = 1;

    for (const cursor of scene.cursors) {
      const sx = screenX(worldX(cursor.x, cursor.y));
      const sy = screenY(worldY(cursor.x, cursor.y));
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx, sy + 15);
      ctx.lineTo(sx + 4, sy + 11.5);
      ctx.lineTo(sx + 10.5, sy + 11);
      ctx.closePath();
      ctx.fillStyle = cursor.color;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "#ffffff";
      ctx.stroke();

      ctx.font = `600 11px ${this.fontFamily}`;
      const width = ctx.measureText(cursor.name).width + 12;
      pill(ctx, sx + 10, sy + 14, width, 18, 6);
      ctx.fillStyle = cursor.color;
      ctx.fill();
      ctx.fillStyle = inkOn(cursor.color);
      ctx.fillText(cursor.name, sx + 10 + width / 2, sy + 23.5);
    }
  }

  // Spawns a "+$1,200" popup whenever a vehicle completes a paid delivery.
  // Every client derives these from Storage updates, so everyone sees them.
  private trackDeliveries(scene: Scene, now: number) {
    if (this.seenVehicles === scene.vehicles) {
      return;
    }
    const firstTime = this.seenVehicles === null;
    this.seenVehicles = scene.vehicles;

    const { size } = this.world;
    const trips = new Map<string, number>();
    for (const [id, vehicle] of scene.vehicles) {
      trips.set(id, vehicle.trips);
      const previous = this.trips.get(id);
      if (
        firstTime ||
        previous === undefined ||
        vehicle.trips <= previous ||
        vehicle.lastIncome <= 0
      ) {
        continue;
      }
      const tile = vehicle.path[vehicle.path.length - 1];
      this.popups.push({
        x: (tile % size) + 0.5,
        y: Math.floor(tile / size) + 0.5,
        text: `+${formatMoney(vehicle.lastIncome)}`,
        color: vehicle.owner === scene.myCompany ? "#7dff6b" : "#ffffff",
        startedAt: now,
      });
    }
    this.trips = trips;
  }

  // The tile under a point on screen, as fractional tile coordinates
  static screenToTile(
    viewport: Viewport,
    camera: Camera,
    screenX: number,
    screenY: number
  ) {
    return tileAt(
      (screenX - viewport.width / 2) / camera.zoom + camera.x,
      (screenY - viewport.height / 2) / camera.zoom + camera.y
    );
  }
}

// Which way the platform on a tile runs, and whether it goes on over the
// tile before it and over the one after it, along that way
function platformAt(scene: Scene, size: number, tile: number) {
  const mask = sidesOf(scene.network.track[tile]);
  const alongX = mask === 0 || (mask & (EAST | WEST)) !== 0;
  const owner = scene.stations.get(String(tile))?.owner;
  const goesOn = (side: number) => {
    const other = scene.stations.get(String(neighbor(size, tile, side)));
    return (
      (mask & side) !== 0 && other?.kind === "rail" && other.owner === owner
    );
  };
  return {
    alongX,
    before: goesOn(alongX ? WEST : NORTH),
    after: goesOn(alongX ? EAST : SOUTH),
  };
}

// The side of a station tile with another parallel platform of the same
// station, if it has one.
function platformPairSide(
  scene: Scene,
  size: number,
  tile: number,
  alongX: boolean
) {
  const owner = scene.stations.get(String(tile))?.owner;
  if (owner === undefined) {
    return null;
  }
  for (const side of alongX ? [NORTH, SOUTH] : [EAST, WEST]) {
    const other = neighbor(size, tile, side);
    const station = other >= 0 ? scene.stations.get(String(other)) : undefined;
    if (station?.kind !== "rail" || station.owner !== owner) {
      continue;
    }
    const mask = sidesOf(scene.network.track[other]);
    const otherAlongX = mask === 0 || (mask & (EAST | WEST)) !== 0;
    if (otherAlongX === alongX) {
      return side;
    }
  }
  return null;
}

// A low island platform in the gap between two parallel tracks
function drawIslandPlatform(
  ctx: Ctx,
  x: number,
  y: number,
  endX: number,
  endY: number,
  alongX: boolean,
  side: number
) {
  const from = 0.2;
  const to = 0.8;
  if (alongX) {
    const boundary = side === SOUTH ? y + 1 : y;
    box(
      ctx,
      0,
      0,
      x + from,
      boundary - 0.06,
      endX + to,
      boundary + 0.06,
      0,
      2.5,
      "#b7b0a3",
      "#d8d1c4"
    );
  } else {
    const boundary = side === EAST ? x + 1 : x;
    box(
      ctx,
      0,
      0,
      boundary - 0.06,
      y + from,
      boundary + 0.06,
      endY + to,
      0,
      2.5,
      "#b7b0a3",
      "#d8d1c4"
    );
  }
}

function drawRoadStop(
  ctx: Ctx,
  x: number,
  y: number,
  alongX: boolean,
  color: string
) {
  if (alongX) {
    box(
      ctx,
      0,
      0,
      x + 0.14,
      y + 0.03,
      x + 0.86,
      y + 0.2,
      0,
      9,
      "#eceef0",
      color
    );
  } else {
    box(
      ctx,
      0,
      0,
      x + 0.03,
      y + 0.14,
      x + 0.2,
      y + 0.86,
      0,
      9,
      "#eceef0",
      color
    );
  }
}

// One tile of a train station: a building along the back of the platform,
// under a roof in the company's color. A joined parallel platform moves
// that building to the outside edge.
function drawPlatform(
  ctx: Ctx,
  x: number,
  y: number,
  alongX: boolean,
  before: boolean,
  after: boolean,
  color: string,
  outside: number | null
) {
  const roof = shade(color, 0.8);
  const from = (gap: number) => (before ? 0 : gap);
  const to = (gap: number) => (after ? 1 : 1 - gap);
  if (alongX) {
    const south = outside === SOUTH;
    const wallHeight = south ? 6 : 12;
    box(
      ctx,
      0,
      0,
      x + from(0.08),
      y + (south ? 0.78 : 0.03),
      x + to(0.08),
      y + (south ? 0.97 : 0.22),
      0,
      wallHeight,
      "#efe6d6",
      south ? "#efe6d6" : roof
    );
    if (!south) {
      box(
        ctx,
        0,
        0,
        x + from(0.04),
        y + 0.01,
        x + to(0.04),
        y + 0.3,
        wallHeight,
        wallHeight + 2,
        color
      );
    }
  } else {
    const east = outside === EAST;
    const wallHeight = east ? 6 : 12;
    box(
      ctx,
      0,
      0,
      x + (east ? 0.78 : 0.03),
      y + from(0.08),
      x + (east ? 0.97 : 0.22),
      y + to(0.08),
      0,
      wallHeight,
      "#efe6d6",
      east ? "#efe6d6" : roof
    );
    if (!east) {
      box(
        ctx,
        0,
        0,
        x + 0.01,
        y + from(0.04),
        x + 0.3,
        y + to(0.04),
        wallHeight,
        wallHeight + 2,
        color
      );
    }
  }
}

// What a depot's vehicles come out over, and what its walls look like
const DEPOT_LOOKS: Record<
  GroundTransport,
  { apron: string; walls: string; height: number }
> = {
  road: { apron: "#7b8088", walls: "#d6d0c4", height: 10 },
  rail: { apron: "#8f8674", walls: "#a8674a", height: 11 },
  water: { apron: "#a07c50", walls: "#c3ccd4", height: 13 },
};

// A garage, an engine shed or a shipyard: a building at the back of its
// tile, with its doors toward the side its vehicles leave by
function drawDepot(
  ctx: Ctx,
  x: number,
  y: number,
  kind: GroundTransport,
  side: number,
  color: string
) {
  const { apron, walls, height } = DEPOT_LOOKS[kind];
  const alongX = side === EAST || side === WEST;
  let x0 = x + 0.08;
  let y0 = y + 0.08;
  let x1 = x + 0.92;
  let y1 = y + 0.92;
  // The strip of ground between the doors and the edge of the tile
  let strip: readonly [number, number, number, number];
  if (side === NORTH) {
    y0 = y + 0.3;
    strip = [x + 0.29, y, x + 0.71, y0];
  } else if (side === SOUTH) {
    y1 = y + 0.7;
    strip = [x + 0.29, y1, x + 0.71, y + 1];
  } else if (side === WEST) {
    x0 = x + 0.3;
    strip = [x, y + 0.29, x0, y + 0.71];
  } else {
    x1 = x + 0.7;
    strip = [x1, y + 0.29, x + 1, y + 0.71];
  }
  // A train comes out over its track and a road vehicle over its drive,
  // which are drawn with the railways and the roads
  if (kind === "water") {
    quad(
      ctx,
      0,
      0,
      [
        [strip[0], strip[1], 0],
        [strip[2], strip[1], 0],
        [strip[2], strip[3], 0],
        [strip[0], strip[3], 0],
      ],
      apron
    );
  }

  if (kind === "road") {
    box(ctx, 0, 0, x0, y0, x1, y1, 0, height, walls, shade(color, 0.85));
    box(ctx, 0, 0, x0, y0, x1, y1, height, height + 1.5, color);
  } else {
    box(ctx, 0, 0, x0, y0, x1, y1, 0, height, walls);
    gableRoof(
      ctx,
      0,
      0,
      x0 - 0.03,
      y0 - 0.03,
      x1 + 0.03,
      y1 + 0.03,
      height,
      kind === "rail" ? 6 : 5,
      color,
      walls,
      alongX
    );
  }
  // The doors only show when they face the camera
  const doors = "#2b2e33";
  if (side === SOUTH) {
    windowBand(ctx, 0, 0, "left", x + 0.3, x + 0.7, y1, 0, height - 2, doors);
  } else if (side === EAST) {
    windowBand(ctx, 0, 0, "right", y + 0.3, y + 0.7, x1, 0, height - 2, doors);
  }
}

// How far from the middle of its track a signal stands, in tiles
const SIGNAL_OFFSET = 0.36;

// The signal whose pole or lights are under a point of the map, as the
// tile that it is on. A signal stands tall, so most of it is drawn over
// the tiles behind its own. `reach` is how far off it the point may be, in
// the pixels of the map at its normal size.
export function signalAt(network: Network, x: number, y: number, reach = 5) {
  const px = worldX(x, y);
  const py = worldY(x, y);
  let found: number | null = null;
  let nearest = Infinity;
  for (const [tile, signal] of network.signals) {
    for (const side of DIRECTIONS) {
      if (!(signal.side & side)) {
        continue;
      }
      const place = signalPlace(network, tile, side);
      const footX = place.x - place.dy * SIGNAL_OFFSET;
      const footY = place.y + place.dx * SIGNAL_OFFSET;
      const across = Math.abs(px - worldX(footX, footY));
      const up = worldY(footX, footY) - py;
      if (
        across <= reach &&
        up >= -reach &&
        up <= SIGNAL_HEIGHT + reach &&
        across < nearest
      ) {
        found = tile;
        nearest = across;
      }
    }
  }
  return found;
}

// How tall a signal is, in pixels
const SIGNAL_HEIGHT = 24.3;

// How wide the box with the lights of a signal is, in tiles: narrow and
// tall
const HEAD_WIDTH = 0.12;

// How far up the screen is as long as one tile along the ground
const TILE_RISE = Math.sqrt(2 * (HALF_W * HALF_W - HALF_H * HALF_H));

// A signal across a track that runs straight across the screen would be
// seen exactly from the side. It is turned this much instead, so that it
// shows its front or its back like any other.
const SIGNAL_TURN = -Math.PI / 5;

// A signal: a narrow traffic light on a pole, turned to face the trains
// that it is for, which are going the way of (trainX, trainY). From the
// front it shows its lights, from behind only its black back. A block
// signal has a single lamp, which is green or red. The others have a green
// one under a red one. One-way ones also have a no-entry sign on the pole, which faces the other way: it is for
// the trains that come from behind. All of it is drawn in perspective, as
// it stands across the track.
function drawSignal(
  ctx: Ctx,
  x: number,
  y: number,
  trainX: number,
  trainY: number,
  kind: SignalKind,
  green: boolean
) {
  const px = worldX(x, y);
  const py = worldY(x, y);
  const turned = Math.abs(trainX + trainY) < 0.3;
  const cos = turned ? Math.cos(SIGNAL_TURN) : 1;
  const sin = turned ? Math.sin(SIGNAL_TURN) : 0;
  const dx = cos * trainX - sin * trainY;
  const dy = sin * trainX + cos * trainY;
  // Whether the camera sees the side that the trains see
  const front = dx + dy < 0;

  // Paints on an upright plane across the track, `at` tiles along it and
  // `height` above the ground: (0, 0) is the middle of what is painted
  const onFace = (at: number, height: number, paint: () => void) => {
    ctx.save();
    ctx.transform(
      worldX(-dy, dx) / TILE_RISE,
      worldY(-dy, dx) / TILE_RISE,
      0,
      1,
      worldX(x + dx * at, y + dy * at),
      worldY(x + dx * at, y + dy * at) - height
    );
    paint();
    ctx.restore();
  };
  const disc = (radius: number, color: string) => {
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.fillStyle = ink(color);
    ctx.fill();
  };
  const post = () => {
    ctx.fillStyle = ink("#4a4e55");
    ctx.fillRect(px - 0.7, py - 14, 1.4, 14);
  };

  ctx.fillStyle = "rgba(0, 0, 0, 0.25)";
  ctx.beginPath();
  ctx.ellipse(px, py, 3, 1.5, 0, 0, Math.PI * 2);
  ctx.fill();
  if (kind !== "oneway") {
    post();
  } else if (front) {
    // The back of the sign
    onFace(0.02, 8.8, () => disc(3.2, "#f4f4f5"));
    post();
  } else {
    post();
    onFace(0.02, 8.8, () => {
      disc(3.2, "#ffffff");
      disc(2.8, "#d92d20");
      ctx.fillStyle = ink("#ffffff");
      ctx.fillRect(-1.9, -0.65, 3.8, 1.3);
    });
  }

  const single = kind === "block";
  const head = () =>
    orientedBox(
      ctx,
      x,
      y,
      dx,
      dy,
      0.07,
      HEAD_WIDTH,
      single ? 14.5 : 13.5,
      single ? 21.5 : 23.5,
      "#1d1f23"
    );
  const lamps: (readonly [height: number, color: string])[] = single
    ? [[18, green ? "#46f06f" : "#ff3b30"]]
    : [
        [16.4, green ? "#46f06f" : "#173f20"],
        [20.9, green ? "#4d1a17" : "#ff3b30"],
      ];
  // The lights stick out of the front a little, so a signal that is seen
  // from behind still shows a sliver of them past its edge
  const lights = () => {
    for (const [height, color] of lamps) {
      orientedBox(
        ctx,
        x - dx * 0.055,
        y - dy * 0.055,
        dx,
        dy,
        0.04,
        0.085,
        height - 1.5,
        height + 1.5,
        color
      );
      if (front) {
        onFace(-0.075, height, () => disc(1.45, color));
      }
    }
  };
  if (front) {
    head();
    lights();
  } else {
    lights();
    head();
  }
}

// Smoke that drifts up from a wreck. `seconds` only has to keep counting.
function drawSmoke(ctx: Ctx, x: number, y: number, seconds: number) {
  const px = worldX(x, y);
  const py = worldY(x, y) - 8;
  for (let puff = 0; puff < 3; puff++) {
    const age = (seconds * 0.45 + puff / 3) % 1;
    ctx.beginPath();
    ctx.arc(
      px + Math.sin(seconds + puff * 2.1) * 2 + age * 5,
      py - age * 20,
      2.5 + age * 4,
      0,
      Math.PI * 2
    );
    ctx.fillStyle = `rgba(60, 60, 64, ${0.55 * (1 - age)})`;
    ctx.fill();
  }
}

// A wooden pier along the shore, with a harbor office in the company's color
function drawDock(ctx: Ctx, x: number, y: number, side: number, color: string) {
  const wood = "#a07c50";
  const planks = "#c39e6c";
  const depth = 0.32;
  const alongX = side === NORTH || side === SOUTH;
  // The pier runs along the edge of the tile that touches land
  let x0 = x + 0.04;
  let y0 = y + 0.04;
  let x1 = x + 0.96;
  let y1 = y + 0.96;
  if (side === NORTH) {
    y0 = y - 0.06;
    y1 = y + depth;
  } else if (side === SOUTH) {
    y0 = y + 1 - depth;
    y1 = y + 1.06;
  } else if (side === WEST) {
    x0 = x - 0.06;
    x1 = x + depth;
  } else {
    x0 = x + 1 - depth;
    x1 = x + 1.06;
  }
  box(ctx, 0, 0, x0, y0, x1, y1, 0, 4, wood, planks);

  const office = alongX
    ? ([x0 + 0.08, y0 + 0.06, x0 + 0.36, y1 - 0.06] as const)
    : ([x0 + 0.06, y0 + 0.08, x1 - 0.06, y0 + 0.36] as const);
  box(
    ctx,
    0,
    0,
    office[0],
    office[1],
    office[2],
    office[3],
    4,
    12,
    "#efe6d6",
    color
  );

  // Bollards to tie ships to
  for (const along of [0.55, 0.8]) {
    const bx = alongX ? x0 + along * (x1 - x0) : (x0 + x1) / 2;
    const by = alongX ? (y0 + y1) / 2 : y0 + along * (y1 - y0);
    box(
      ctx,
      0,
      0,
      bx - 0.025,
      by - 0.025,
      bx + 0.025,
      by + 0.025,
      4,
      7,
      "#3f4348"
    );
  }
}

const SHIP_LENGTH = 0.74;
// How far ahead a ship that leaves its lane is looked up, to tell which
// way it points
const SWERVE_MS = 200;
// How far from the middle of a tile ships sail on open water
const SHIP_LANE = 0.2;
// How big each kind of ship is next to the others
const SHIP_SIZES: Record<string, number> = {
  barge: 1.25,
  ferry: 1.1,
  hovercraft: 0.95,
  catamaran: 0.9,
};

// A shape seen from above, as [along, across] in tiles, with the bow
// pointing along the first axis
type Outline = readonly (readonly [number, number])[];
const HULL: Outline = [
  [0.37, 0],
  [0.2, 0.1],
  [-0.33, 0.1],
  [-0.37, 0.06],
  [-0.37, -0.06],
  [-0.33, -0.1],
  [0.2, -0.1],
];
// A barge is as blunt at the bow as at the stern
const BARGE_HULL: Outline = [
  [0.37, 0.06],
  [0.33, 0.1],
  [-0.33, 0.1],
  [-0.37, 0.06],
  [-0.37, -0.06],
  [-0.33, -0.1],
  [0.33, -0.1],
  [0.37, -0.06],
];
// The skirt of a hovercraft: broad, with its corners cut off
const SKIRT: Outline = [
  [0.3, 0.07],
  [0.25, 0.14],
  [-0.27, 0.14],
  [-0.32, 0.09],
  [-0.32, -0.09],
  [-0.27, -0.14],
  [0.25, -0.14],
  [0.3, -0.07],
];
// The hull of a catamaran: slim, and it comes to a point at the bow
const CATAMARAN_HULL: Outline = [
  [0.38, 0],
  [0.27, 0.055],
  [0.08, 0.095],
  [-0.3, 0.095],
  [-0.36, 0.065],
  [-0.36, -0.065],
  [-0.3, -0.095],
  [0.08, -0.095],
  [0.27, -0.055],
];
const HULL_HEIGHT = 5;
const BARGE_HEIGHT = 3;
const SKIRT_HEIGHT = 4;
const CATAMARAN_HEIGHT = 3;
// How far up its mast goes above the deck, and how far the boom of its
// sail swings out from the line of the hull
const MAST = 27;
const BOOM_SWING = Math.PI / 8;
const SAILCLOTH = "#f7f4ea";
const FOAM = "rgba(255, 255, 255, 0.4)";
const HULL_PAINT = "#2b3440";
const WINDOWS = "#3a4858";

// A ship that sails the way of (dx, dy). Every model has a shape of its
// own. A barge is long and low: a wheelhouse at the stern, and an open hold
// in front of it. A ferry is a broad ship with a long cabin and a funnel. A
// hovercraft is a flat deck on a black skirt, with two fans at the back. A
// catamaran is a slim, low hull with a small cabin, under a tall sail.
function drawShip(
  ctx: Ctx,
  x: number,
  y: number,
  dx: number,
  dy: number,
  color: string,
  passengers: boolean,
  cargo: Cargo | null,
  model: string
) {
  const scale = SHIP_SIZES[model] ?? 1;
  const load = passengers ? null : cargoColor(cargo);
  // Which side of the ship the camera sees: 1 for its right, -1 for its left
  // A ship that sails straight at the camera or away from it shows neither
  // side, and one that sails straight across the screen has no end that is
  // further away: which it is then is left to no rounding
  const nearSide = dx - dy > -1e-6 ? 1 : -1;

  // A flat shape at a height, `beam` times as wide as its outline and
  // `grow` times as big
  const flat = (
    shape: Outline,
    z: number,
    beam: number,
    fill: string,
    grow = 1
  ) =>
    quad(
      ctx,
      0,
      0,
      shape.map(
        ([along, across]): Point3 => [
          x + (dx * along - dy * across * beam) * grow * scale,
          y + (dy * along + dx * across * beam) * grow * scale,
          z,
        ]
      ),
      fill
    );
  // A hull is built up in thin layers, so that it looks right from every
  // direction. The top two are in the color of the company.
  const hull = (
    shape: Outline,
    beam: number,
    from: number,
    height: number,
    paint: string
  ) => {
    for (let layer = 0; layer < height; layer++) {
      flat(shape, from + layer, beam, layer < height - 2 ? paint : color);
    }
  };
  // A solid with the outline of `shape`, between two heights: the walls
  // that the camera sees, each as light as the way it faces, under a top.
  // The outline goes around from the bow by the left side of the ship.
  const solid = (
    shape: Outline,
    z0: number,
    z1: number,
    paint: string,
    top: string
  ) => {
    const corners = shape.map(([along, across]): readonly [number, number] => [
      x + (dx * along - dy * across) * scale,
      y + (dy * along + dx * across) * scale,
    ]);
    corners.forEach((from, index) => {
      const to = corners[(index + 1) % corners.length];
      const length = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
      const nx = (to[1] - from[1]) / length;
      const ny = (from[0] - to[0]) / length;
      if (nx + ny <= 0.001) {
        return;
      }
      quad(
        ctx,
        0,
        0,
        [
          [from[0], from[1], z1],
          [to[0], to[1], z1],
          [to[0], to[1], z0],
          [from[0], from[1], z0],
        ],
        shade(paint, 0.75 + 0.09 * (ny - nx))
      );
    });
    quad(
      ctx,
      0,
      0,
      corners.map(([cx, cy]): Point3 => [cx, cy, z1]),
      top
    );
  };
  // A point on board, by how far along the hull it is (the bow is
  // positive), how far across it and how high up
  const aboard = (along: number, across: number, z: number): Point3 => [
    x + (dx * along - dy * across) * scale,
    y + (dy * along + dx * across) * scale,
    z,
  ];
  // A box on board, by how far along the hull its middle is and how far
  // across it
  const part = (
    along: number,
    across: number,
    length: number,
    width: number,
    z0: number,
    z1: number,
    side: string,
    top = side
  ) =>
    orientedBox(
      ctx,
      x + (dx * along - dy * across) * scale,
      y + (dy * along + dx * across) * scale,
      dx,
      dy,
      length * scale,
      width * scale,
      z0,
      z1,
      side,
      top
    );
  // A cabin: a white wall, a row of windows around it, and a roof
  const cabin = (
    along: number,
    length: number,
    width: number,
    floor: number,
    [wall, glass, roof]: readonly [number, number, number],
    panes: string,
    roofSide: string,
    roofTop = roofSide
  ) => {
    const sill = floor + wall;
    part(along, 0, length, width, floor, sill, "#f4f4f5");
    part(along, 0, length, width, sill, sill + glass, panes);
    part(
      along,
      0,
      length,
      width,
      sill + glass,
      sill + glass + roof,
      roofSide,
      roofTop
    );
  };
  // What stands on a ship, from its stern to its bow: whichever is further
  // from the camera goes first
  const inOrder = (...parts: (() => void)[]) => {
    if (dx + dy < -1e-6) {
      parts.reverse();
    }
    for (const draw of parts) {
      draw();
    }
  };

  if (model === "barge") {
    const deck = BARGE_HEIGHT;
    flat(BARGE_HULL, 0, 1.1, FOAM, 1.08);
    hull(BARGE_HULL, 1.1, 0, deck, HULL_PAINT);
    flat(BARGE_HULL, deck, 1.1, "#c9b48a");
    inOrder(
      () =>
        cabin(
          -0.29,
          0.11,
          0.15,
          deck,
          [3.5, 2, 1.5],
          WINDOWS,
          "#f4f4f5",
          color
        ),
      () => {
        // The hold is open: what the barge carries shows over its rim
        part(0.05, 0, 0.56, 0.19, deck, deck + 1.5, "#59606a", "#343a42");
        if (load) {
          part(
            0.05,
            0,
            0.52,
            0.15,
            deck + 0.5,
            deck + 2.5,
            shade(load, 0.8),
            load
          );
        } else if (passengers) {
          part(
            0.05,
            0,
            0.52,
            0.15,
            deck + 0.5,
            deck + 2.5,
            "#6b7078",
            "#e8edf2"
          );
        }
      }
    );
  } else if (model === "hovercraft") {
    const deck = SKIRT_HEIGHT;
    // Spray all around it, and a skirt that bulges out at the bottom
    flat(SKIRT, 0, 1, FOAM, 1.25);
    flat(SKIRT, 0, 1, "#1f2329", 1.06);
    flat(SKIRT, 1, 1, "#1f2329", 1.06);
    flat(SKIRT, 2, 1, "#1f2329");
    flat(SKIRT, 3, 1, color);
    flat(SKIRT, deck, 1, "#d5d9de", 0.94);
    const fan = (across: number) =>
      part(
        -0.22,
        across,
        0.07,
        0.085,
        deck + 1,
        deck + 8,
        "#3f4650",
        "#8a929c"
      );
    inOrder(
      () => {
        // A fin between the two fans that push it along
        fan(-0.065 * nearSide);
        part(-0.27, 0, 0.07, 0.02, deck, deck + 9, color);
        fan(0.065 * nearSide);
      },
      () => {
        if (load) {
          part(-0.11, 0, 0.06, 0.1, deck, deck + 2, load);
        }
      },
      () => cabin(0.08, 0.26, 0.17, deck, [2, 2, 1.5], WINDOWS, color)
    );
  } else if (model === "catamaran") {
    const deck = CATAMARAN_HEIGHT;
    flat(CATAMARAN_HULL, 0, 1, FOAM, 1.16);
    solid(CATAMARAN_HULL, 0, deck - 1.2, "#eef1f4", "#eef1f4");
    solid(CATAMARAN_HULL, deck - 1.2, deck, color, "#dfd2ae");

    // The boom is always out to the same side of the boat, far enough that
    // the sail doesn't show only its edge on any of the eight courses. The
    // sail is as light as the way it faces.
    const swing = 1;
    const mast = 0.07;
    const foot = deck + 4.5;
    const reach = 0.36;
    const clew = [
      mast - reach * Math.cos(BOOM_SWING),
      swing * reach * Math.sin(BOOM_SWING),
    ] as const;
    const sheetX = dx * (clew[0] - mast) - dy * clew[1];
    const sheetY = dy * (clew[0] - mast) + dx * clew[1];
    const facing = sheetY - sheetX > 0 ? 1 : -1;
    const light =
      0.9 - (0.07 * facing * (sheetX + sheetY)) / Math.hypot(sheetX, sheetY);
    const head = deck + MAST - 1.5;
    // The top of the sail is in the color of the company
    const band = 0.3;
    inOrder(
      () =>
        part(
          -0.29,
          0,
          0.07,
          0.11,
          deck,
          deck + 1.4,
          "#6b7078",
          load ?? (passengers ? "#cfd6dd" : "#4b5057")
        ),
      () =>
        cabin(-0.1, 0.2, 0.1, deck, [0.7, 1.1, 0.7], WINDOWS, "#f4f4f5", color),
      () => {
        part(mast, 0, 0.016, 0.016, deck, deck + MAST, "#4a4f57");
        strut(
          ctx,
          0,
          0,
          aboard(mast, 0, foot),
          aboard(clew[0], clew[1], foot),
          1,
          "#4a4f57"
        );
        quad(
          ctx,
          0,
          0,
          [
            aboard(mast, 0, foot),
            aboard(mast, 0, head),
            aboard(clew[0], clew[1], foot),
          ],
          shade(SAILCLOTH, light)
        );
        quad(
          ctx,
          0,
          0,
          [
            aboard(mast, 0, head),
            aboard(mast, 0, head - (head - foot) * band),
            aboard(
              mast + (clew[0] - mast) * band,
              clew[1] * band,
              head - (head - foot) * band
            ),
          ],
          shade(color, light)
        );
      },
      // The sail at the bow, from the top of the mast down to the deck
      () =>
        quad(
          ctx,
          0,
          0,
          [
            aboard(0.33, 0, deck + 0.5),
            aboard(mast + 0.015, 0, head - 4),
            aboard(mast + 0.03, swing * 0.07, deck + 3),
          ],
          shade(SAILCLOTH, light - 0.06)
        )
    );
  } else {
    const deck = HULL_HEIGHT;
    flat(HULL, 0, 1.15, FOAM, 1.18);
    hull(HULL, 1.15, 0, deck, HULL_PAINT);
    flat(HULL, deck, 1.15, passengers ? "#e8edf2" : "#c9b48a");
    inOrder(
      () => {
        cabin(
          -0.02,
          0.44,
          0.17,
          deck,
          [1.5, 2, 1.5],
          "#6f8fae",
          "#f4f4f5",
          "#ffffff"
        );
        // The funnel stands on the roof of the cabin, toward the stern
        part(
          -0.16,
          0,
          0.07,
          0.08,
          deck + 5,
          deck + 10,
          color,
          shade(color, 0.7)
        );
      },
      () => {
        if (load) {
          part(0.25, 0, 0.07, 0.09, deck, deck + 2, load);
        }
      }
    );
  }
}

function cargoColor(cargo: Cargo | null) {
  return cargo ? CARGO[cargo].color : null;
}

// How far above the ground the body of a vehicle starts
const VEHICLE_FLOOR = 1.5;

function shadow(
  ctx: Ctx,
  x: number,
  y: number,
  dx: number,
  dy: number,
  length: number,
  width: number
) {
  // The dark under a vehicle, where its wheels are. Where the sun shines,
  // the wheels also join the shadow of the vehicle to the vehicle.
  orientedBox(ctx, x, y, dx, dy, length, width, 0, 0, "rgba(0, 0, 0, 0.22)");
  castUnder(x, y, dx, dy, length, width, VEHICLE_FLOOR);
}

// How long each kind of road vehicle is, in tiles
const ROAD_LENGTHS: Record<string, number> = {
  cub: 0.29,
  hauler: 0.36,
  titan: 0.44,
  sprinter: 0.33,
};
// A coach is longer than the truck of its model, and a double-decker
// shorter
const BUS_LENGTHS: Record<string, number> = {
  ...ROAD_LENGTHS,
  sprinter: 0.37,
  titan: 0.4,
};
const BUS_GLASS = "#34495e";
const BUS_TINTED = "#1f2b38";
const BUS_WHITE = "#f4f4f5";

// A block of a vehicle, `along` tiles ahead of its middle
type VehiclePart = (
  along: number,
  length: number,
  width: number,
  z0: number,
  z1: number,
  side: string,
  top?: string
) => void;

// The four buses. Each is put together from its back to its front, and
// whichever of the two is further from the camera goes first.
const BUSES: Record<
  string,
  (part: VehiclePart, length: number, color: string) => (() => void)[]
> = {
  // A little bus with its engine out in front under a bonnet, and the
  // luggage up on the roof
  cub: (part, length, color) => {
    const bonnet = 0.075;
    const cabin = length - bonnet;
    const cabinAt = -bonnet / 2;
    return [
      () => {
        part(cabinAt, cabin, 0.16, 1.5, 4.6, color);
        part(cabinAt, cabin - 0.01, 0.15, 4.6, 7.2, BUS_GLASS);
        part(cabinAt, cabin, 0.16, 7.2, 8.2, shade(color, 0.9), BUS_WHITE);
        part(cabinAt - 0.02, cabin - 0.09, 0.11, 8.2, 8.6, "#7b828a");
        part(cabinAt - 0.045, 0.05, 0.09, 8.6, 9.8, "#8a6642", "#a67c52");
        part(cabinAt + 0.015, 0.04, 0.07, 8.6, 9.4, "#4f6b52", "#64866a");
      },
      () => {
        const at = length / 2 - bonnet / 2;
        part(at, bonnet, 0.14, 1.5, 4.2, color, shade(color, 1.15));
        part(at + 0.03, 0.02, 0.1, 2.2, 3.6, "#d8dde2");
      },
    ];
  },
  // A city bus: a long box with a flat front, a stripe under its windows,
  // its number over the windscreen and the air conditioning on the roof
  hauler: (part, length, color) => [
    () => {
      part(0, length, 0.16, 1.5, 4.2, color);
      part(0, length, 0.16, 4.2, 4.9, BUS_WHITE);
      part(0, length - 0.01, 0.15, 4.9, 7.6, BUS_GLASS);
      part(0, length, 0.16, 7.6, 8.6, color, BUS_WHITE);
      part(-0.07, 0.12, 0.1, 8.6, 9.6, "#aab1b9", "#cfd5db");
      part(0.09, 0.05, 0.08, 8.6, 9.1, "#aab1b9", "#cfd5db");
    },
    () => {
      const at = length / 2 - 0.008;
      part(at, 0.02, 0.145, 3, 6.5, BUS_TINTED);
      part(at, 0.02, 0.145, 6.5, 7.6, "#f2c14b");
    },
  ],
  // A coach: low and sleek, with dark glass all the way round, a nose that
  // slopes down to the road and a fin over its engine at the back
  sprinter: (part, length, color) => {
    const nose = 0.09;
    const body = length - nose;
    const bodyAt = -nose / 2;
    return [
      () => {
        part(bodyAt, body, 0.155, 1, 3.4, color);
        part(bodyAt, body, 0.155, 3.4, 4.1, BUS_WHITE);
        part(bodyAt, body - 0.01, 0.145, 4.1, 6.4, BUS_TINTED);
        part(bodyAt, body, 0.155, 6.4, 7.2, color, shade(color, 1.1));
        part(bodyAt + 0.01, body - 0.1, 0.07, 7.2, 7.5, "#22303f", "#5d7890");
        part(bodyAt - body / 2 + 0.035, 0.05, 0.155, 7.2, 8.4, color);
      },
      () => {
        const at = length / 2 - nose / 2;
        part(at - 0.02, 0.05, 0.15, 1, 5.4, BUS_TINTED, "#4a627a");
        part(at + 0.025, 0.04, 0.145, 1, 3.4, color, shade(color, 1.15));
      },
    ];
  },
  // A double-decker: two rows of windows, one above the other
  titan: (part, length, color) => [
    () => {
      part(0, length, 0.165, 1.5, 3.9, color);
      part(0, length - 0.01, 0.155, 3.9, 6, BUS_GLASS);
      part(0, length, 0.165, 6, 6.6, "#f3e3b3");
      part(0, length, 0.165, 6.6, 7.9, color);
      part(0, length - 0.01, 0.155, 7.9, 10, BUS_GLASS);
      part(0, length, 0.165, 10, 11, color, shade(color, 1.12));
      part(0, length - 0.08, 0.1, 11, 11.3, BUS_WHITE);
    },
    () => {
      const at = length / 2 - 0.008;
      part(at, 0.02, 0.15, 2.8, 6, BUS_TINTED);
      part(at, 0.02, 0.15, 6.6, 7.6, "#f2c14b");
      part(at, 0.02, 0.15, 7.9, 10, BUS_TINTED);
    },
  ],
};

function drawRoadVehicle(
  ctx: Ctx,
  x: number,
  y: number,
  dx: number,
  dy: number,
  color: string,
  passengers: boolean,
  cargo: Cargo | null,
  model: string
) {
  const length =
    (passengers ? BUS_LENGTHS[model] : ROAD_LENGTHS[model]) ?? 0.36;
  const tall = model === "titan" ? 1.5 : 0;
  shadow(ctx, x, y, dx, dy, length + 0.04, 0.2);

  const part: VehiclePart = (along, len, width, z0, z1, side, top = side) =>
    orientedBox(
      ctx,
      x + dx * along,
      y + dy * along,
      dx,
      dy,
      len,
      width,
      z0,
      z1,
      side,
      top
    );

  if (passengers) {
    const parts = (BUSES[model] ?? BUSES.hauler)(part, length, color);
    for (const draw of dx + dy > 0 ? parts : parts.reverse()) {
      draw();
    }
    return;
  }

  if (model === "sprinter") {
    const load = cargoColor(cargo);
    const cabLength = 0.1;
    const bedLength = length - cabLength;
    const cabAt = length / 2 - cabLength / 2;
    const bedAt = -length / 2 + bedLength / 2;
    const cab = () => {
      part(cabAt, cabLength, 0.15, 1, 5.5, color, shade(color, 1.1));
      part(cabAt + 0.03, 0.05, 0.12, 2.5, 5.8, "#22303f");
      part(cabAt, cabLength - 0.02, 0.14, 5.5, 6.5, "#f4f4f5");
    };
    const bed = () => {
      part(bedAt, bedLength, 0.15, 1, 4, "#6b7078");
      if (load) {
        part(bedAt, bedLength - 0.02, 0.14, 4, 7, load, shade(load, 1.2));
      }
    };
    if (dx + dy > 0) {
      bed();
      cab();
    } else {
      cab();
      bed();
    }
    return;
  }

  const load = cargoColor(cargo);
  const cabLength = 0.11;
  const bedLength = length - cabLength;
  const cabAt = length / 2 - cabLength / 2;
  const bedAt = -length / 2 + bedLength / 2;
  const cab = () =>
    orientedBox(
      ctx,
      x + dx * cabAt,
      y + dy * cabAt,
      dx,
      dy,
      cabLength,
      0.16,
      1.5,
      9 + tall,
      color,
      shade(color, 1.2)
    );
  const bed = () => {
    orientedBox(
      ctx,
      x + dx * bedAt,
      y + dy * bedAt,
      dx,
      dy,
      bedLength,
      0.16,
      1.5,
      4.5,
      "#6b7078"
    );
    if (load) {
      orientedBox(
        ctx,
        x + dx * bedAt,
        y + dy * bedAt,
        dx,
        dy,
        bedLength - 0.02,
        0.14,
        4.5,
        8 + tall,
        load,
        shade(load, 1.2)
      );
    }
  };

  // Whichever half is further from the camera goes first
  if (dx + dy > 0) {
    bed();
    cab();
  } else {
    cab();
    bed();
  }
}

// Draws a block of an engine, `along` tiles ahead of its middle
type EnginePart = (
  along: number,
  length: number,
  width: number,
  z0: number,
  z1: number,
  side: string,
  top?: string
) => void;

// The parts of an engine, drawn from whichever end is further from the
// camera
function drawEngineParts(
  ctx: Ctx,
  x: number,
  y: number,
  dx: number,
  dy: number,
  // From the back of the engine to its front
  parts: ((part: EnginePart) => void)[]
) {
  const part: EnginePart = (along, length, width, z0, z1, side, top = side) =>
    orientedBox(
      ctx,
      x + dx * along,
      y + dy * along,
      dx,
      dy,
      length,
      width,
      z0,
      z1,
      side,
      top
    );
  part(0, 0.41, 0.18, 0.8, 2.5, "#2f3237");
  for (const draw of dx + dy < 0 ? [...parts].reverse() : parts) {
    draw(part);
  }
}

// A steam engine: the cab at the back, a black boiler with a brass dome,
// and a chimney up front
function drawSteamEngine(
  ctx: Ctx,
  x: number,
  y: number,
  dx: number,
  dy: number,
  color: string
) {
  const black = "#26282c";
  drawEngineParts(ctx, x, y, dx, dy, [
    (part) => {
      part(-0.13, 0.12, 0.18, 2.5, 9.5, color);
      part(-0.13, 0.13, 0.19, 9.5, 10.8, shade(color, 0.75), shade(color, 1.1));
    },
    (part) => {
      part(0.05, 0.24, 0.13, 2.5, 8, black, "#3a3d43");
      part(0.02, 0.05, 0.07, 8, 10, "#c9a13a", "#e3c05a");
    },
    (part) => {
      part(0.13, 0.045, 0.06, 8, 12.5, black, "#111214");
      part(0.19, 0.03, 0.17, 2.5, 4.2, "#b5392c");
    },
  ]);
}

// An electric engine: a smooth body with a cab at each end, and a
// pantograph on its roof
function drawElectricEngine(
  ctx: Ctx,
  x: number,
  y: number,
  dx: number,
  dy: number,
  color: string
) {
  const glass = "#22303f";
  const end = (at: number) => (part: EnginePart) => {
    part(at, 0.05, 0.15, 2.5, 6.5, color);
    part(at, 0.05, 0.15, 6.5, 9, glass, shade(color, 0.85));
  };
  drawEngineParts(ctx, x, y, dx, dy, [
    end(-0.18),
    (part) => {
      part(0, 0.31, 0.17, 2.5, 5, "#f4f4f5");
      part(0, 0.31, 0.17, 5, 10, color, "#c8ced6");
      part(0, 0.1, 0.02, 10, 12.5, "#3a3d43");
      part(0, 0.03, 0.14, 12.5, 13, "#3a3d43");
    },
    end(0.18),
  ]);
}

// The nose of a bullet train from the side: how far ahead of the middle of
// the car it reaches at each height. Blunt at the tip, then a long slope
// back up to the roof.
const BULLET_NOSE: readonly (readonly [z: number, along: number])[] = [
  [2.5, 0.196],
  [3.3, 0.205],
  [6.4, 0.12],
  [9, 0.005],
];

function bulletNoseAt(z: number) {
  const index = Math.max(
    1,
    BULLET_NOSE.findIndex(([height]) => height >= z)
  );
  const [z0, along0] = BULLET_NOSE[index - 1];
  const [z1, along1] = BULLET_NOSE[index];
  return along0 + ((along1 - along0) * (z - z0)) / (z1 - z0);
}

// A car of a bullet train: a white shell with a band in the color of the
// company and a row of windows. The power car has a wedge of a nose, which
// the windows go around as its windscreen. A carriage is the same shell
// without one, and the last carriage has the nose at its back.
function drawBulletCar(
  ctx: Ctx,
  x: number,
  y: number,
  dx: number,
  dy: number,
  color: string,
  nose: boolean
) {
  const shell = "#f0f2f5";
  // As long as any other carriage, so there is a gap to the next one
  const back = -0.18;
  // The car between two heights
  const layer = (z0: number, z1: number, side: string, top = side) =>
    orientedProfile(
      ctx,
      x,
      y,
      dx,
      dy,
      0.17,
      [
        [back, z0],
        ...(nose
          ? [
              [bulletNoseAt(z0), z0] as const,
              ...BULLET_NOSE.filter(([z]) => z > z0 && z < z1).map(
                ([z, along]) => [along, z] as const
              ),
              [bulletNoseAt(z1), z1] as const,
            ]
          : [[-back, z0] as const, [-back, z1] as const]),
        [back, z1],
      ],
      side,
      top
    );
  const reach = nose ? 0.02 : 0;
  orientedBox(
    ctx,
    x + (dx * reach) / 2,
    y + (dy * reach) / 2,
    dx,
    dy,
    0.36 + reach,
    0.18,
    0.8,
    2.5,
    "#2f3237"
  );
  layer(2.5, 4, shell);
  layer(4, 5.1, color);
  layer(5.1, 6.2, shell);
  layer(6.2, 7.6, "#22303f");
  layer(7.6, 9, shell, "#e4e8ed");
}

// A diesel engine: a long hood over the motor, the driver's cab, and a
// short nose in front of it
function drawLocomotive(
  ctx: Ctx,
  x: number,
  y: number,
  dx: number,
  dy: number,
  color: string
) {
  // A part of the engine, `along` tiles ahead of its middle
  const part = (
    along: number,
    length: number,
    width: number,
    z0: number,
    z1: number,
    side: string,
    top = side
  ) =>
    orientedBox(
      ctx,
      x + dx * along,
      y + dy * along,
      dx,
      dy,
      length,
      width,
      z0,
      z1,
      side,
      top
    );
  const dark = "#2f3237";
  const roof = shade(color, 0.8);

  const hood = () => {
    part(-0.08, 0.24, 0.16, 2.5, 6, color);
    part(-0.08, 0.24, 0.16, 6, 7.2, "#f4f4f5");
    part(-0.08, 0.24, 0.16, 7.2, 10, color, roof);
    part(-0.04, 0.06, 0.09, 10, 10.8, dark, "#565b63");
    part(-0.14, 0.035, 0.05, 10, 12.6, dark, "#1c1d20");
  };
  const cab = () => {
    part(0.085, 0.09, 0.18, 2.5, 8, color);
    part(0.085, 0.09, 0.18, 8, 11, "#22303f");
    part(0.085, 0.1, 0.19, 11, 12.3, roof, shade(color, 1.15));
  };
  const nose = () => {
    part(0.165, 0.07, 0.16, 2.5, 6, color);
    part(0.165, 0.07, 0.16, 6, 7.2, "#f4f4f5", color);
    part(0.201, 0.006, 0.08, 3.8, 5.4, "#fff3b0");
  };

  part(0, 0.41, 0.18, 0.8, 2.5, dark);
  // Whichever end is further from the camera goes first
  const parts = [hood, cab, nose];
  if (dx + dy < 0) {
    parts.reverse();
  }
  for (const draw of parts) {
    draw();
  }
}

function drawTrainCar(
  ctx: Ctx,
  x: number,
  y: number,
  dx: number,
  dy: number,
  color: string,
  // Which engine pulls the train, and which part of the train this is
  model: string,
  part: "engine" | "carriage" | "last",
  passengers: boolean,
  cargo: Cargo | null
) {
  shadow(ctx, x, y, dx, dy, 0.42, 0.22);

  if (part === "engine") {
    if (model === "kettle") {
      drawSteamEngine(ctx, x, y, dx, dy, color);
    } else if (model === "arrow") {
      drawElectricEngine(ctx, x, y, dx, dy, color);
    } else if (model === "bullet") {
      drawBulletCar(ctx, x, y, dx, dy, color, true);
    } else {
      drawLocomotive(ctx, x, y, dx, dy, color);
    }
    return;
  }

  if (passengers && model === "bullet") {
    // Its coaches are part of the train, and the last one looks back
    if (part === "last") {
      drawBulletCar(ctx, x, y, -dx, -dy, color, true);
    } else {
      drawBulletCar(ctx, x, y, dx, dy, color, false);
    }
    return;
  }
  if (passengers) {
    orientedBox(ctx, x, y, dx, dy, 0.36, 0.17, 1.5, 6, color);
    orientedBox(
      ctx,
      x,
      y,
      dx,
      dy,
      0.36,
      0.17,
      6,
      9.5,
      "#e5eaf0",
      shade(color, 0.85)
    );
    return;
  }

  const load = cargoColor(cargo);
  orientedBox(ctx, x, y, dx, dy, 0.36, 0.17, 1.5, 5, "#6b7078");
  if (load) {
    orientedBox(ctx, x, y, dx, dy, 0.33, 0.14, 5, 8.5, load, shade(load, 1.2));
  }
}

// What the map is drawn with, and what is on it right now. The camera in a
// vehicle's window draws the same map a second time, around the vehicle.
export type MapView = { renderer: Renderer; scene: Scene };
