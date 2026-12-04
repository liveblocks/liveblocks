import { AIRPORT_WIDTH } from "../constants";
import type { Ctx, Point3, Ring } from "./shapes";
import {
  GLASS,
  TILE_RISE,
  box,
  castUnder,
  gableRoof,
  orientedProfile,
  orientedTube,
  quad,
  shade,
  windowBand,
  worldX,
  worldY,
} from "./shapes";
import { ink } from "./theme";

// How long each model of plane is, in tiles
export const PLANE_LENGTHS: Record<string, number> = {
  puffin: 0.5,
  comet: 0.8,
  condor: 0.66,
  albatross: 0.95,
};

const BODY = "#e8ecef";
const DARK = "#2a3038";
const TARMAC = "#5b6169";
const APRON = "#d8d4cc";
const RUNWAY_MARK = "#f5f5f0";
const TAXI = "#e8c84a";

const WING = "#cdd2d8";
const ENGINE = "#7c838c";

// A shape seen from above, as [along, across] in tiles
type Outline = readonly (readonly [along: number, across: number])[];

// What every model of plane is made of. Lengths are in tiles and heights
// in pixels.
type Airframe = {
  // How wide and how tall its body is
  width: number;
  height: number;
  // Its wings, and the smaller ones at its tail: where along the plane
  // the middle of each is, how long it is there and at its tip, how far
  // out the tip is, and how far behind
  wing: Wing;
  tail: Wing;
  // How tall its fin is
  fin: number;
  // How far out along each wing its jet engines hang
  jets?: readonly number[];
  // The same for engines with a propeller, and how long its blades are
  props?: readonly number[];
  blades?: number;
  // A plane with one propeller has it on its nose
  nose?: number;
  // The biggest one has a second deck behind its cockpit
  deck?: boolean;
};
type Wing = {
  at: number;
  root: number;
  tip: number;
  span: number;
  sweep: number;
};

const AIRFRAMES: Record<string, Airframe> = {
  puffin: {
    width: 0.12,
    height: 5.4,
    wing: { at: 0.04, root: 0.11, tip: 0.07, span: 0.29, sweep: 0.012 },
    tail: { at: -0.2, root: 0.07, tip: 0.045, span: 0.11, sweep: 0.015 },
    fin: 4.2,
    nose: 4.6,
  },
  condor: {
    width: 0.125,
    height: 5.8,
    wing: { at: 0.04, root: 0.125, tip: 0.07, span: 0.38, sweep: 0.02 },
    tail: { at: -0.275, root: 0.08, tip: 0.05, span: 0.13, sweep: 0.02 },
    fin: 4.8,
    props: [0.14, 0.29],
    blades: 3.1,
  },
  comet: {
    width: 0.13,
    height: 6,
    wing: { at: 0.05, root: 0.21, tip: 0.07, span: 0.4, sweep: 0.15 },
    tail: { at: -0.33, root: 0.1, tip: 0.045, span: 0.15, sweep: 0.06 },
    fin: 5.5,
    jets: [0.2],
  },
  albatross: {
    width: 0.165,
    height: 7.2,
    wing: { at: 0.06, root: 0.27, tip: 0.08, span: 0.5, sweep: 0.19 },
    tail: { at: -0.39, root: 0.12, tip: 0.05, span: 0.19, sweep: 0.07 },
    fin: 6.5,
    jets: [0.2, 0.36],
    deck: true,
  },
};

// The body of a plane, as the rings of a tube from its nose to its tail:
// a rounded nose that droops a little, as wide all the way to behind the
// wings, and from there a tail that gets thinner and sweeps up
const NOSE = 0.17;
const TAIL = 0.4;
function bodyRings(frame: Airframe, length: number, z: number): Ring[] {
  const { width, height } = frame;
  return [
    0,
    0.025,
    0.07,
    NOSE,
    1 - TAIL,
    1 - TAIL * 0.6,
    1 - TAIL * 0.25,
    1,
  ].map((part) => {
    const round =
      part < NOSE
        ? Math.sqrt(1 - (1 - part / NOSE) ** 2)
        : part > 1 - TAIL
          ? 1 - 0.76 * ((part - (1 - TAIL)) / TAIL) ** 1.4
          : 1;
    const lean = part < NOSE ? -0.3 : 0.8;
    return [
      length / 2 - part * length,
      z + height / 2 + (1 - round) * (height / 2) * lean,
      (width / 2) * round,
      (height / 2) * round,
    ];
  });
}
// The band of the body that the windows of the cockpit are in
const COCKPIT = 2;

// One wing seen from above, from the middle of the plane to its tip, which
// is rounded
function wingShape({ at, root, tip, span, sweep }: Wing): Outline {
  const end = at - sweep;
  return [
    [at + root / 2, 0],
    [end + tip / 2, span * 0.9],
    [end + tip * 0.3, span * 0.975],
    [end, span],
    [end - tip * 0.3, span * 0.975],
    [end - tip / 2, span * 0.9],
    [at - root / 2, 0],
  ];
}

// How far along the plane the front of a wing is, `out` tiles from the
// middle
function frontOf({ at, root, tip, span, sweep }: Wing, out: number) {
  const from = at + root / 2;
  return from + (at - sweep + tip / 2 - from) * (out / span);
}

// A wing on one side of a plane: 1 for its right, -1 for its left. It is
// `lift` pixels higher for every tile out from the middle.
function drawWing(
  ctx: Ctx,
  x: number,
  y: number,
  dx: number,
  dy: number,
  shape: Outline,
  side: number,
  z: number,
  lift: number,
  color: string
) {
  const at = (rise: number) =>
    shape.map(
      ([along, across]): Point3 => [
        x + dx * along - dy * across * side,
        y + dy * along + dx * across * side,
        z + rise + across * lift,
      ]
    );
  quad(ctx, 0, 0, at(0), shade(color, 0.72));
  quad(ctx, 0, 0, at(1), color);
}

// A jet engine: a short tube, open at both ends
function drawJet(
  ctx: Ctx,
  x: number,
  y: number,
  dx: number,
  dy: number,
  z: number,
  size: number
) {
  orientedTube(
    ctx,
    x,
    y,
    dx,
    dy,
    [
      [0.06 * size, z, 0.03 * size, 1.3 * size],
      [0.035 * size, z, 0.036 * size, 1.55 * size],
      [-0.03 * size, z, 0.034 * size, 1.45 * size],
      [-0.06 * size, z, 0.021 * size, 0.9 * size],
    ],
    () => ENGINE,
    6,
    ["#22262c", "#34393f"]
  );
}

// An engine with a propeller on the front of it, `blades` pixels long
function drawPropEngine(
  ctx: Ctx,
  x: number,
  y: number,
  dx: number,
  dy: number,
  z: number,
  blades: number,
  seconds: number,
  spin: number
) {
  const propeller = () =>
    drawPropeller(
      ctx,
      x + dx * 0.062,
      y + dy * 0.062,
      z,
      dx,
      dy,
      blades,
      seconds,
      spin
    );
  // The propeller of a plane that flies away from the camera is behind
  // its engine
  const toward = dx + dy > 0;
  if (!toward) {
    propeller();
  }
  orientedTube(
    ctx,
    x,
    y,
    dx,
    dy,
    [
      [0.07, z, 0, 0],
      [0.052, z, 0.019, 0.85],
      [0.01, z, 0.026, 1.2],
      [-0.05, z, 0.016, 0.7],
    ],
    () => ENGINE,
    6
  );
  if (toward) {
    propeller();
  }
}

// How fast the blur of a propeller at full speed seems to turn, in turns a
// second: far slower than the propeller, as it does to the eye
const BLUR_TURNS = 1.3;
// A propeller that is starting or stopping turns this many times
const SPIN_TURNS = 4;

// A propeller with two blades, `radius` pixels long, on the front of what
// flies toward (dx, dy). It turns in the plane that faces that way, so it
// is seen as wide as that plane is from the camera: not at all from the
// side. `spin` is how fast it turns: 0 is still, with its blades to be
// seen, and 1 is full speed, with only the blur of them.
function drawPropeller(
  ctx: Ctx,
  x: number,
  y: number,
  z: number,
  dx: number,
  dy: number,
  radius: number,
  seconds: number,
  spin: number
) {
  // A circle of 1 around (0, 0) becomes the circle that the tips of the
  // blades go round, as it is on the screen
  const across = radius / TILE_RISE;
  const trace = (draw: () => void) => {
    ctx.save();
    ctx.translate(worldX(x, y), worldY(x, y) - z);
    ctx.transform(
      worldX(-dy, dx) * across,
      worldY(-dy, dx) * across,
      0,
      -radius,
      0,
      0
    );
    ctx.beginPath();
    draw();
    ctx.restore();
  };
  const alpha = ctx.globalAlpha;

  if (spin > 0) {
    ctx.globalAlpha = alpha * spin;
    trace(() => ctx.arc(0, 0, 1, 0, Math.PI * 2));
    ctx.fillStyle = ink("rgba(205, 214, 224, 0.3)");
    ctx.fill();
    ctx.strokeStyle = ink("rgba(96, 106, 118, 0.4)");
    ctx.lineWidth = 0.4;
    ctx.stroke();
    // Where the blades are the most of the time
    const turn = seconds * BLUR_TURNS * Math.PI * 2;
    trace(() => {
      for (const blade of [turn, turn + Math.PI]) {
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, 1, blade - 0.5, blade + 0.5);
        ctx.closePath();
      }
    });
    ctx.fillStyle = ink("rgba(70, 80, 92, 0.26)");
    ctx.fill();
  }

  if (spin < 1) {
    ctx.globalAlpha = alpha * (1 - spin);
    const turn = 0.6 + spin * spin * SPIN_TURNS * Math.PI * 2;
    trace(() => {
      for (const blade of [turn, turn + Math.PI]) {
        ctx.moveTo(0.16 * Math.cos(blade - 1.2), 0.16 * Math.sin(blade - 1.2));
        ctx.lineTo(Math.cos(blade - 0.1), Math.sin(blade - 0.1));
        ctx.lineTo(Math.cos(blade + 0.1), Math.sin(blade + 0.1));
        ctx.lineTo(0.16 * Math.cos(blade + 1.2), 0.16 * Math.sin(blade + 1.2));
        ctx.closePath();
      }
    });
    ctx.fillStyle = ink("#3a4149");
    ctx.fill();
  }

  ctx.globalAlpha = alpha;
  trace(() => ctx.arc(0, 0, 0.2, 0, Math.PI * 2));
  ctx.fillStyle = ink("#c9cfd6");
  ctx.fill();
}

// A plane that flies the way of (dx, dy), with its wheels `z` pixels up.
// What is on the far side of its body is drawn before it, and what is on
// the near side after.
function drawAirframe(
  ctx: Ctx,
  x: number,
  y: number,
  dx: number,
  dy: number,
  z: number,
  color: string,
  model: string,
  seconds: number,
  spin: number
) {
  const frame = AIRFRAMES[model] ?? AIRFRAMES.puffin;
  const length = PLANE_LENGTHS[model] ?? PLANE_LENGTHS.puffin;
  const { width, height, wing, tail } = frame;
  const roof = shade(color, 0.9);
  const toward = dx + dy > 0;
  // Which side of the plane the camera sees: 1 for its right, -1 for its
  // left
  const near = dx - dy > -1e-6 ? 1 : -1;
  const wingZ = z + height * 0.28;
  const lift = 4;
  const size = width / 0.13;

  const half = (side: number) => {
    const engine = (out: number, ahead: number, below: number) =>
      [
        x + dx * (frontOf(wing, out) + ahead) - dy * out * side,
        y + dy * (frontOf(wing, out) + ahead) + dx * out * side,
        wingZ + out * lift + below,
      ] as const;
    for (const out of frame.jets ?? []) {
      const [ex, ey, ez] = engine(out, 0.005, -1.2 * size);
      drawJet(ctx, ex, ey, dx, dy, ez, size);
    }
    drawWing(ctx, x, y, dx, dy, wingShape(wing), side, wingZ, lift, WING);
    for (const out of frame.props ?? []) {
      const [ex, ey, ez] = engine(out, -0.01, 0.5);
      drawPropEngine(ctx, ex, ey, dx, dy, ez, frame.blades ?? 3, seconds, spin);
    }
  };
  const tailplane = (side: number) =>
    drawWing(
      ctx,
      x,
      y,
      dx,
      dy,
      wingShape(tail),
      side,
      z + height * 0.66,
      0,
      BODY
    );
  const propeller = () => {
    if (frame.nose !== undefined) {
      drawPropeller(
        ctx,
        x + dx * (length / 2 + 0.005),
        y + dy * (length / 2 + 0.005),
        z + height * 0.35,
        dx,
        dy,
        frame.nose,
        seconds,
        spin
      );
    }
  };

  tailplane(-near);
  half(-near);
  if (!toward) {
    propeller();
  }
  // White, with a roof in the color of the company and dark glass around
  // the cockpit
  orientedTube(
    ctx,
    x,
    y,
    dx,
    dy,
    bodyRings(frame, length, z),
    (band, up) =>
      band === COCKPIT && up > 0
        ? up > 0.9
          ? GLASS
          : DARK
        : up > 0.9 && band > COCKPIT
          ? roof
          : BODY,
    8,
    [null, BODY]
  );
  if (frame.deck) {
    // It sits on the roof, with windows of its own at the front
    const middle = z + height * 0.94;
    const tall = height * 0.17;
    const wide = width * 0.27;
    orientedTube(
      ctx,
      x,
      y,
      dx,
      dy,
      [
        [length * 0.36, middle - tall * 0.5, 0, 0],
        [length * 0.335, middle - tall * 0.15, wide * 0.7, tall * 0.7],
        [length * 0.29, middle, wide, tall],
        [length * 0.13, middle, wide, tall],
        [length * 0.03, middle - tall * 0.6, 0, 0],
      ],
      (band, up) => (band === 1 && up > 0 ? DARK : up > 0.9 ? roof : BODY)
    );
  }
  half(near);
  tailplane(near);
  // The fin stands on the tail, swept back
  const back = -length / 2;
  const chord = tail.root * 1.5;
  const foot = z + height * 0.9;
  orientedProfile(
    ctx,
    x,
    y,
    dx,
    dy,
    0.02,
    [
      [back + chord + 0.03, foot],
      [back + chord * 0.4 + 0.02, foot + frame.fin - 1],
      [back + chord * 0.25 + 0.015, foot + frame.fin],
      [back + 0.012, foot + frame.fin],
      [back + 0.03, foot],
    ],
    color
  );
  if (toward) {
    propeller();
  }
}

// How far above the ground a plane is when it stands on its wheels
const WHEELS = 2;

// A plane over a point of the map, `height` pixels up. `seconds` turns its
// propellers, and `spin` is how fast: from 0, when they are still, to 1.
export function drawPlane(
  ctx: Ctx,
  x: number,
  y: number,
  dx: number,
  dy: number,
  height: number,
  color: string,
  model: string,
  seconds: number,
  spin: number
): void {
  // On the ground it stands on its wheels
  const z = height === 0 ? WHEELS : height;
  if (height === 0) {
    const length = PLANE_LENGTHS[model] ?? PLANE_LENGTHS.puffin;
    castUnder(x, y, dx, dy, length * 0.8, 0.1, WHEELS);
  }
  drawAirframe(ctx, x, y, dx, dy, z, color, model, seconds, spin);
}

// The shadow of a plane on the ground under it. It gets smaller and fainter
// as the plane climbs. It is drawn apart from the plane, since what hides
// the one doesn't have to hide the other.
export function drawPlaneShadow(
  ctx: Ctx,
  x: number,
  y: number,
  height: number,
  model: string
): void {
  const len = PLANE_LENGTHS[model] ?? PLANE_LENGTHS.puffin;
  const far = Math.min(1, height / 64);
  const radius = len * 24 * (1 - far * 0.35);
  ctx.beginPath();
  ctx.ellipse(
    worldX(x, y),
    worldY(x, y),
    radius,
    radius / 2,
    0,
    0,
    Math.PI * 2
  );
  ctx.fillStyle = ink(`rgba(0, 0, 0, ${(0.24 - far * 0.1).toFixed(2)})`);
  ctx.fill();
}

// Where a point of a tile is when the tile is turned by `turns` quarter
// turns clockwise about its middle
function turned(turns: number, lx: number, ly: number): [number, number] {
  switch (turns & 3) {
    case 0:
      return [lx, ly];
    case 1:
      return [1 - ly, lx];
    case 2:
      return [1 - lx, 1 - ly];
    default:
      return [ly, 1 - lx];
  }
}

type Rect = readonly [x0: number, y0: number, x1: number, y1: number];

// The same for a rectangle on the tile at (x, y), which stays a rectangle
function turnedRect(
  turns: number,
  x: number,
  y: number,
  a0: number,
  b0: number,
  a1: number,
  b1: number
): Rect {
  const [tx0, ty0] = turned(turns, a0, b0);
  const [tx1, ty1] = turned(turns, a1, b1);
  return [
    x + Math.min(tx0, tx1),
    y + Math.min(ty0, ty1),
    x + Math.max(tx0, tx1),
    y + Math.max(ty0, ty1),
  ];
}

// A band on the wall of a block that faces the runway, `inset` from both
// of its ends. Nothing if that wall faces away from the camera.
function frontBand(
  ctx: Ctx,
  turns: number,
  [x0, y0, x1, y1]: Rect,
  inset: number,
  z0: number,
  z1: number,
  color: string
) {
  if ((turns & 3) === 0) {
    windowBand(ctx, 0, 0, "left", x0 + inset, x1 - inset, y1, z0, z1, color);
  } else if ((turns & 3) === 3) {
    windowBand(ctx, 0, 0, "right", y0 + inset, y1 - inset, x1, z0, z1, color);
  }
}

function runwayGround(
  ctx: Ctx,
  x: number,
  y: number,
  column: number,
  turns: number
) {
  const at = (a: number, b: number, z: number): Point3 => {
    const [ta, tb] = turned(turns, a, b);
    return [x + ta, y + tb, z];
  };

  quad(ctx, 0, 0, [at(0, 0, 0), at(1, 0, 0), at(1, 1, 0), at(0, 1, 0)], TARMAC);

  const dashStep = 0.14;
  const dashLen = 0.07;
  const markNarrow = 0.48;
  const markWide = 0.52;
  for (let along = 0; along < AIRPORT_WIDTH; along += dashStep) {
    const start = along - column;
    const end = start + dashLen;
    const t0 = Math.max(0, start);
    const t1 = Math.min(1, end);
    if (t1 <= t0) {
      continue;
    }
    quad(
      ctx,
      0,
      0,
      [
        at(t0, markNarrow, 0.02),
        at(t1, markNarrow, 0.02),
        at(t1, markWide, 0.02),
        at(t0, markWide, 0.02),
      ],
      RUNWAY_MARK
    );
  }

  const stripe = (from: number, to: number) => {
    for (let s = 0.08; s <= 0.92; s += 0.12) {
      quad(
        ctx,
        0,
        0,
        [
          at(from, s, 0.02),
          at(to, s, 0.02),
          at(to, s + 0.06, 0.02),
          at(from, s + 0.06, 0.02),
        ],
        RUNWAY_MARK
      );
    }
  };

  if (column === 0) {
    stripe(0.02, 0.08);
  }
  if (column === 3) {
    stripe(0.92, 0.98);
  }

  const markA0 = column === 0 ? 0.01 : 0;
  const markA1 = column === AIRPORT_WIDTH - 1 ? 0.99 : 1;
  quad(
    ctx,
    0,
    0,
    [
      at(markA0, 0.02, 0.02),
      at(markA1, 0.02, 0.02),
      at(markA1, 0.05, 0.02),
      at(markA0, 0.05, 0.02),
    ],
    RUNWAY_MARK
  );
  quad(
    ctx,
    0,
    0,
    [
      at(markA0, 0.95, 0.02),
      at(markA1, 0.95, 0.02),
      at(markA1, 0.98, 0.02),
      at(markA0, 0.98, 0.02),
    ],
    RUNWAY_MARK
  );
}

function apronGround(
  ctx: Ctx,
  x: number,
  y: number,
  taxi: boolean,
  turns: number
) {
  const at = (a: number, b: number, z: number): Point3 => {
    const [ta, tb] = turned(turns, a, b);
    return [x + ta, y + tb, z];
  };

  quad(ctx, 0, 0, [at(0, 0, 0), at(1, 0, 0), at(1, 1, 0), at(0, 1, 0)], APRON);
  if (taxi) {
    quad(
      ctx,
      0,
      0,
      [
        at(0.47, 0.5, 0.02),
        at(0.53, 0.5, 0.02),
        at(0.53, 1, 0.02),
        at(0.47, 1, 0.02),
      ],
      TAXI
    );
  }
}

function terminalStanding(
  ctx: Ctx,
  x: number,
  y: number,
  column: number,
  color: string,
  turns: number
) {
  const walls = "#ebe6dc";
  const roof = shade(color, 0.82);
  const a0 = column === 0 ? 0.02 : 0;
  const a1 = column === 0 ? 1 : 0.98;
  const rect = turnedRect(turns, x, y, a0, 0.06, a1, 0.34);
  box(ctx, 0, 0, ...rect, 0, 10, walls, roof);
  frontBand(ctx, turns, rect, 0.06, 2, 8, GLASS);
}

function towerStanding(
  ctx: Ctx,
  x: number,
  y: number,
  color: string,
  turns: number
) {
  const [x0, y0, x1, y1] = turnedRect(turns, x, y, 0.44, 0.36, 0.56, 0.48);
  box(ctx, 0, 0, x0, y0, x1, y1, 0, 22, "#e2ddd4");
  const [x2, y2, x3, y3] = turnedRect(turns, x, y, 0.36, 0.32, 0.64, 0.52);
  box(ctx, 0, 0, x2, y2, x3, y3, 22, 28, "#d8dde3", GLASS);
  const [x4, y4, x5, y5] = turnedRect(turns, x, y, 0.34, 0.31, 0.66, 0.53);
  box(ctx, 0, 0, x4, y4, x5, y5, 28, 31, color);
}

// How tall what stands on each tile of the back row is, and the hangar
export const AIRPORT_TOPS: readonly number[] = [10, 10, 31, 0];
export const HANGAR_TOP = 19;

// One tile of an airport, by where in the airport it is. Its back row has
// the terminal over two tiles, the tower, and the ground in front of the
// hangar. Its front row is the runway. What lies flat (`ground`) and what
// stands on it are drawn apart, so that planes can go between the two.
// `turns` is how many quarter turns clockwise the airport stands from the
// way with its runway to the south of its back row.
export function drawAirportTile(
  ctx: Ctx,
  x: number,
  y: number,
  column: number,
  row: number,
  color: string,
  ground: boolean,
  turns = 0
): void {
  if (row === 1) {
    if (ground) {
      runwayGround(ctx, x, y, column, turns);
    }
    return;
  }

  if (ground) {
    apronGround(ctx, x, y, column === 3, turns);
    return;
  }

  if (column === 0 || column === 1) {
    terminalStanding(ctx, x, y, column, color, turns);
  } else if (column === 2) {
    towerStanding(ctx, x, y, color, turns);
  }
}

// The hangar of an airport, with its doors toward the runway
export function drawHangar(
  ctx: Ctx,
  x: number,
  y: number,
  color: string,
  turns = 0
): void {
  const walls = "#cfd5dc";
  const rect = turnedRect(turns, x, y, 0.06, 0.04, 0.94, 0.72);
  box(ctx, 0, 0, ...rect, 0, 14, walls);
  gableRoof(
    ctx,
    0,
    0,
    ...turnedRect(turns, x, y, 0.04, 0.02, 0.96, 0.74),
    14,
    5,
    color,
    walls,
    (turns & 1) === 0
  );
  frontBand(ctx, turns, rect, 0.22, 0, 12, "#252930");
}
