import {
  box,
  castingShadows,
  type Ctx,
  cylinder,
  gableRoof,
  GLASS,
  HALF_H,
  HALF_W,
  hipRoof,
  type Point3,
  quad,
  shade,
  windowBand,
} from "./shapes";
import { currentTheme, ink } from "./theme";

// Buildings and industries are dressed with small things: bars in their
// windows, tiles on their roofs, pipes, crates, fences. From far away they
// add up to a texture, and from close by each of them can be made out.
//
// All of it goes through this file. How much of it is drawn:
//   0  none: buildings are the plain shapes that they are built from
//   1  what is big enough to make out from far away, like the aisles and
//      the lamps of the stadium: panes, doors, bands of tiles, what stands
//      on a roof or in a yard
//   2  the small things too: frames, bricks, boards, rails, fences
export const DETAIL: number = 1;

export const DETAILED = DETAIL > 0;
const FINE = DETAIL > 1;

// The thinnest line and the narrowest patch that are drawn when the small
// things are left out, in pixels of a sprite
const MIN_LINE = 0.7;
const MIN_PATCH = 0.9;

export type Side = "left" | "right";

const TRIM = "#f3f0e8";
const STEEL = "#8d9399";
const DARK = "#3a3d42";

/* ------------------------------------------------------------------------
 * Lines and patches. They are painted over a face that is there already,
 * so they have no outline and no shadow of their own.
 * --------------------------------------------------------------------- */

const project = (ox: number, oy: number, [x, y, z]: Point3) =>
  [ox + (x - y) * HALF_W, oy + (x + y) * HALF_H - z] as const;

function trace(ctx: Ctx, ox: number, oy: number, points: readonly Point3[]) {
  ctx.beginPath();
  points.forEach((point, index) => {
    const [px, py] = project(ox, oy, point);
    if (index === 0) {
      ctx.moveTo(px, py);
    } else {
      ctx.lineTo(px, py);
    }
  });
}

// How wide a patch is across its narrow side: about its area, over the
// length of its longest edge
function narrow(points: readonly Point3[]) {
  const spots = points.map((point) => project(0, 0, point));
  let longest = 0;
  spots.forEach(([x, y], index) => {
    const [nx, ny] = spots[(index + 1) % spots.length];
    longest = Math.max(longest, Math.hypot(nx - x, ny - y));
  });
  return Math.abs(area(spots)) / 2 < longest * MIN_PATCH;
}

export function patch(
  ctx: Ctx,
  ox: number,
  oy: number,
  points: readonly Point3[],
  color: string
) {
  if (!DETAILED || castingShadows() || (!FINE && narrow(points))) {
    return;
  }
  trace(ctx, ox, oy, points);
  ctx.closePath();
  ctx.fillStyle = ink(color);
  ctx.fill();
}

export function line(
  ctx: Ctx,
  ox: number,
  oy: number,
  points: readonly Point3[],
  color: string,
  width = 0.4
) {
  if (!DETAILED || castingShadows() || (!FINE && width < MIN_LINE)) {
    return;
  }
  trace(ctx, ox, oy, points);
  ctx.strokeStyle = ink(color);
  ctx.lineWidth = width;
  ctx.lineCap = "butt";
  ctx.lineJoin = "miter";
  ctx.stroke();
}

// Something that stands on the ground or on a roof, built of the shapes
// that buildings are built of: it is only there with the details
export function extra(draw: () => void) {
  if (DETAILED) {
    draw();
  }
}

// One of the small things, built of those shapes or drawn by hand
export function fine(draw: () => void) {
  if (FINE) {
    draw();
  }
}

// A point of a wall: `along` it, where the wall is `at`, and how high
const onWall = (side: Side, along: number, at: number, z: number): Point3 =>
  side === "left" ? [along, at, z] : [at, along, z];

// The wall on the right is away from the light
const lit = (side: Side, color: string) =>
  side === "left" ? color : shade(color, 0.82);

// A rectangle on a wall
export function panel(
  ctx: Ctx,
  ox: number,
  oy: number,
  side: Side,
  from: number,
  to: number,
  at: number,
  z0: number,
  z1: number,
  color: string
) {
  patch(
    ctx,
    ox,
    oy,
    [
      onWall(side, from, at, z1),
      onWall(side, to, at, z1),
      onWall(side, to, at, z0),
      onWall(side, from, at, z0),
    ],
    color
  );
}

// Lines along a wall, one above the other: boards, or courses of brick
export function courses(
  ctx: Ctx,
  ox: number,
  oy: number,
  side: Side,
  from: number,
  to: number,
  at: number,
  z0: number,
  z1: number,
  color: string,
  every = 1.6,
  width = 0.3
) {
  for (let z = z0 + every; z < z1 - 0.2; z += every) {
    line(
      ctx,
      ox,
      oy,
      [onWall(side, from, at, z), onWall(side, to, at, z)],
      color,
      width
    );
  }
}

// Lines up a wall, one next to the other: sheets of metal, or planks
export function seams(
  ctx: Ctx,
  ox: number,
  oy: number,
  side: Side,
  from: number,
  to: number,
  at: number,
  z0: number,
  z1: number,
  color: string,
  every = 0.06,
  width = 0.3
) {
  const count = Math.max(1, Math.round((to - from) / every));
  for (let index = 1; index < count; index++) {
    const along = from + ((to - from) * index) / count;
    line(
      ctx,
      ox,
      oy,
      [onWall(side, along, at, z0), onWall(side, along, at, z1)],
      color,
      width
    );
  }
}

/* ------------------------------------------------------------------------
 * Windows and doors
 * --------------------------------------------------------------------- */

// Which windows have the light on only depends on where they are, as in
// `windowBand`
const lightOn = (from: number, at: number, z0: number) =>
  Math.floor(from * 97 + at * 57 + z0 * 13) % 5 < 3;

// A window with a frame, bars and a sill. A long band of glass is a row of
// panes instead, with the rooms behind it lit one by one.
function glazing(
  ctx: Ctx,
  ox: number,
  oy: number,
  side: Side,
  from: number,
  to: number,
  at: number,
  z0: number,
  z1: number
) {
  const { lights } = currentTheme();
  const width = to - from;
  const height = z1 - z0;
  const small = width <= 0.26;
  const columns = small
    ? width >= 0.105
      ? 2
      : 1
    : Math.max(2, Math.round(width / 0.085));
  const rows = height >= 8.5 ? Math.round(height / 4.2) : height >= 4.4 ? 2 : 1;
  const frame = lit(side, small ? TRIM : shade(GLASS, 0.62));
  // How thick the frame and the bars are, along the wall and up it
  const [bar, rail] = small ? [0.012, 0.42] : [0.009, 0.34];
  // How many panes share a room
  const room = small ? columns : 3;

  if (small && z0 >= 1) {
    panel(
      ctx,
      ox,
      oy,
      side,
      from - 0.014,
      to + 0.014,
      at,
      z0 - 0.75,
      z0,
      lit(side, "#fbf9f3")
    );
  }
  panel(ctx, ox, oy, side, from, to, at, z0, z1, frame);
  const wide = (width - bar) / columns;
  const tall = (height - rail) / rows;
  for (let column = 0; column < columns; column++) {
    const a = from + bar + column * wide;
    const b = a + wide - bar;
    const first = from + Math.floor(column / room) * room * wide;
    for (let row = 0; row < rows; row++) {
      const low = z0 + rail + row * tall;
      const high = low + tall - rail;
      if (lights && lightOn(first, at, z0 + row * tall)) {
        // Like the plain windows, not in the colors of the theme
        trace(ctx, ox, oy, [
          onWall(side, a, at, high),
          onWall(side, b, at, high),
          onWall(side, b, at, low),
          onWall(side, a, at, low),
        ]);
        ctx.closePath();
        ctx.fillStyle = lights;
        ctx.fill();
        continue;
      }
      panel(ctx, ox, oy, side, a, b, at, low, high, GLASS);
      // The sky, in the top corner of the glass
      patch(
        ctx,
        ox,
        oy,
        [
          onWall(side, a, at, high),
          onWall(side, a + (b - a) * 0.7, at, high),
          onWall(side, a, at, low + (high - low) * 0.3),
        ],
        shade(GLASS, 1.22)
      );
      // The frame keeps the light off the top of it
      panel(ctx, ox, oy, side, a, b, at, high - 0.3, high, shade(GLASS, 0.72));
    }
  }
}

// A window without its small parts: glass, with a light bar between its
// panes
function panes(
  ctx: Ctx,
  ox: number,
  oy: number,
  side: Side,
  from: number,
  to: number,
  at: number,
  z0: number,
  z1: number
) {
  windowBand(ctx, ox, oy, side, from, to, at, z0, z1, GLASS);
  const width = to - from;
  const height = z1 - z0;
  const small = width <= 0.26;
  const columns = small
    ? width >= 0.15
      ? 2
      : 1
    : Math.max(2, Math.round(width / 0.15));
  // A tall and narrow one is a strip of glass, from floor to floor
  const rows = !small && height >= 8.5 ? Math.round(height / 4.2) : 1;
  // Light, like the aisles between the seats of the stadium: a dark bar
  // reads as a line drawn on the glass
  const bar = lit(side, TRIM);
  for (let column = 1; column < columns; column++) {
    const along = from + (width * column) / columns;
    panel(ctx, ox, oy, side, along - 0.016, along + 0.016, at, z0, z1, bar);
  }
  for (let row = 1; row < rows; row++) {
    const z = z0 + (height * row) / rows;
    panel(ctx, ox, oy, side, from, to, at, z - 0.55, z + 0.55, bar);
  }
}

// A door without its small parts: its leaves, a window over it, and a
// step
function plainDoor(
  ctx: Ctx,
  ox: number,
  oy: number,
  side: Side,
  from: number,
  to: number,
  at: number,
  z0: number,
  z1: number,
  color: string
) {
  const { lights } = currentTheme();
  const wood = lit(side, color);
  const light = z1 - z0 >= 6 ? 1.4 : 0;
  panel(ctx, ox, oy, side, from, to, at, z0, z1 - light, wood);
  if (light) {
    panel(
      ctx,
      ox,
      oy,
      side,
      from,
      to,
      at,
      z1 - light,
      z1,
      lights && lightOn(from, at, z0) ? "#ffe9a6" : shade(GLASS, 1.1)
    );
  }
  if (to - from > 0.17) {
    const middle = (from + to) / 2;
    panel(
      ctx,
      ox,
      oy,
      side,
      middle - 0.016,
      middle + 0.016,
      at,
      z0,
      z1 - light,
      shade(wood, 0.62)
    );
  }
  if (z0 === 0) {
    const [x0, y0, x1, y1] =
      side === "left"
        ? [from - 0.012, at, to + 0.012, at + 0.035]
        : [at, from - 0.012, at + 0.035, to + 0.012];
    box(ctx, ox, oy, x0, y0, x1, y1, 0, 0.7, "#cfc9bb");
  }
}

// A door in a frame, with panels. A wide one has two leaves, and a wider
// one than that is the door of a barn, made of planks.
function doorway(
  ctx: Ctx,
  ox: number,
  oy: number,
  side: Side,
  from: number,
  to: number,
  at: number,
  z0: number,
  z1: number,
  color: string
) {
  const { lights } = currentTheme();
  const width = to - from;
  const height = z1 - z0;
  const wood = lit(side, color);
  panel(ctx, ox, oy, side, from, to, at, z0, z1, shade(wood, 0.62));
  const bar = 0.012;
  // A window over the door, when there is room for one
  const light = height >= 6 ? 1.3 : 0;
  if (light) {
    panel(
      ctx,
      ox,
      oy,
      side,
      from + bar,
      to - bar,
      at,
      z1 - light - 0.2,
      z1 - 0.4,
      lights && lightOn(from, at, z0) ? "#ffe9a6" : shade(GLASS, 1.1)
    );
  }
  const top = z1 - light - 0.55;
  const leaves = width > 0.17 ? 2 : 1;
  const wide = (width - bar) / leaves;
  for (let leaf = 0; leaf < leaves; leaf++) {
    const a = from + bar + leaf * wide;
    const b = a + wide - bar;
    panel(ctx, ox, oy, side, a, b, at, z0, top, wood);
    if (width > 0.3) {
      seams(ctx, ox, oy, side, a, b, at, z0, top, shade(wood, 0.8), 0.05);
      line(
        ctx,
        ox,
        oy,
        [onWall(side, a, at, z0), onWall(side, b, at, top)],
        shade(wood, 0.74),
        0.45
      );
      continue;
    }
    const inset = (b - a) * 0.2;
    const middle = z0 + (top - z0) * 0.48;
    for (const [low, high] of [
      [z0 + 0.7, middle - 0.3],
      [middle + 0.3, top - 0.6],
    ]) {
      panel(
        ctx,
        ox,
        oy,
        side,
        a + inset,
        b - inset,
        at,
        low,
        high,
        shade(wood, 1.16)
      );
    }
    // The handle, on the side where the leaves meet
    const handle = leaf === 0 ? b - inset * 0.6 : a + inset * 0.6;
    panel(
      ctx,
      ox,
      oy,
      side,
      handle - 0.006,
      handle + 0.006,
      at,
      middle - 0.35,
      middle + 0.35,
      "#e8d28a"
    );
  }
  if (z0 === 0) {
    // A step up to it
    const [x0, y0, x1, y1] =
      side === "left"
        ? [from - 0.012, at, to + 0.012, at + 0.035]
        : [at, from - 0.012, at + 0.035, to + 0.012];
    box(ctx, ox, oy, x0, y0, x1, y1, 0, 0.7, "#cfc9bb");
  }
}

// What doors are made of
const DOORS = new Set(["#7a5236", "#6b4a2b"]);

// A band of one color on a wall, as `windowBand` draws it, except that
// glass becomes a window and wood a door
export function opening(
  ctx: Ctx,
  ox: number,
  oy: number,
  side: Side,
  from: number,
  to: number,
  at: number,
  z0: number,
  z1: number,
  color: string
) {
  if (DETAILED && color === GLASS) {
    (FINE ? glazing : panes)(ctx, ox, oy, side, from, to, at, z0, z1);
  } else if (DETAILED && DOORS.has(color)) {
    (FINE ? doorway : plainDoor)(
      ctx,
      ox,
      oy,
      side,
      from,
      to,
      at,
      z0,
      z1,
      color
    );
  } else {
    windowBand(ctx, ox, oy, side, from, to, at, z0, z1, color);
  }
}

// A window or a door that the plain picture does not have at all
export function inset(
  ctx: Ctx,
  ox: number,
  oy: number,
  side: Side,
  from: number,
  to: number,
  at: number,
  z0: number,
  z1: number,
  color: string
) {
  if (DETAILED) {
    opening(ctx, ox, oy, side, from, to, at, z0, z1, color);
  }
}

/* ------------------------------------------------------------------------
 * Roofs
 * --------------------------------------------------------------------- */

const mix = (a: Point3, b: Point3, t: number): Point3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

function area(points: readonly (readonly [number, number])[]) {
  let sum = 0;
  points.forEach(([x, y], index) => {
    const [nx, ny] = points[(index + 1) % points.length];
    sum += x * ny - nx * y;
  });
  return sum;
}

// Whether a slope of a roof shows from where the map is looked at: one
// that is steep and faces away doesn't
function shows(points: readonly Point3[]) {
  const sloped = area(points.map((point) => project(0, 0, point)));
  const flat = area(points.map(([x, y]) => project(0, 0, [x, y, 0])));
  return sloped * flat > 0;
}

// Snow lies on a roof this light, and hides what it is made of
const snowy = (color: string) => {
  const value = parseInt(color.slice(1), 16);
  return Math.min((value >> 16) & 255, (value >> 8) & 255, value & 255) > 190;
};

// Rows of tiles on a slope of a roof, between its eave and its ridge. The
// ridge of a slope that comes to a point is that point, twice.
export function tiles(
  ctx: Ctx,
  ox: number,
  oy: number,
  eave0: Point3,
  eave1: Point3,
  ridge0: Point3,
  ridge1: Point3,
  color: string
) {
  if (!shows([eave0, eave1, ridge1, ridge0]) || snowy(color)) {
    return;
  }
  const at = (along: number, up: number) =>
    mix(mix(eave0, eave1, along), mix(ridge0, ridge1, along), up);
  const [x0, y0] = project(ox, oy, at(0.5, 0));
  const [x1, y1] = project(ox, oy, at(0.5, 1));
  if (!FINE) {
    // Without the small things, every other row of tiles is a little
    // darker, like the rows of seats in the stadium
    const bands = Math.max(2, Math.round(Math.hypot(x1 - x0, y1 - y0) / 2.6));
    for (let band = 1; band < bands; band += 2) {
      patch(
        ctx,
        ox,
        oy,
        [
          at(0, band / bands),
          at(1, band / bands),
          at(1, (band + 1) / bands),
          at(0, (band + 1) / bands),
        ],
        shade(color, 0.93)
      );
    }
    return;
  }
  const rows = Math.max(2, Math.round(Math.hypot(x1 - x0, y1 - y0) / 2.2));
  const columns = Math.max(
    2,
    Math.round(Math.hypot(eave1[0] - eave0[0], eave1[1] - eave0[1]) / 0.055)
  );
  const joint = shade(color, 0.9);
  for (let row = 0; row < rows; row++) {
    // Every other row is half a tile along
    for (let column = row % 2 ? 0.5 : 1; column < columns; column++) {
      line(
        ctx,
        ox,
        oy,
        [
          at(column / columns, row / rows),
          at(column / columns, (row + 1) / rows),
        ],
        joint,
        0.22
      );
    }
  }
  for (let row = 1; row < rows; row++) {
    line(
      ctx,
      ox,
      oy,
      [at(0, row / rows), at(1, row / rows)],
      shade(color, 0.8),
      0.3
    );
  }
  // The edge of the roof, and the dark under it
  line(ctx, ox, oy, [at(0, 0), at(1, 0)], shade(color, 0.58), 0.5);
}

// A pitched roof, as `gableRoof` draws it, with tiles on it, a cap on its
// ridge, and boards along the edges of its gable
export function tiledGable(
  ctx: Ctx,
  ox: number,
  oy: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  z: number,
  rise: number,
  color: string,
  wallColor: string,
  ridgeAlongX = true
) {
  gableRoof(
    ctx,
    ox,
    oy,
    x0,
    y0,
    x1,
    y1,
    z,
    rise,
    color,
    wallColor,
    ridgeAlongX
  );
  if (!DETAILED) {
    return;
  }
  const top = z + rise;
  const xm = (x0 + x1) / 2;
  const ym = (y0 + y1) / 2;
  const board = snowy(color) ? shade(wallColor, 0.6) : "#e9e4d8";
  if (ridgeAlongX) {
    const ridge: [Point3, Point3] = [
      [x0, ym, top],
      [x1, ym, top],
    ];
    tiles(ctx, ox, oy, [x0, y0, z], [x1, y0, z], ...ridge, shade(color, 0.7));
    tiles(ctx, ox, oy, [x0, y1, z], [x1, y1, z], ...ridge, color);
    line(
      ctx,
      ox,
      oy,
      [
        [x1, y0, z],
        [x1, ym, top],
        [x1, y1, z],
      ],
      shade(board, 0.8),
      0.6
    );
    if (rise >= 6) {
      // An air vent, up in the gable
      panel(
        ctx,
        ox,
        oy,
        "right",
        ym - 0.025,
        ym + 0.025,
        x1,
        z + rise * 0.28,
        z + rise * 0.56,
        shade(wallColor, 0.42)
      );
    }
    line(ctx, ox, oy, ridge, shade(color, 1.22), 0.7);
  } else {
    const ridge: [Point3, Point3] = [
      [xm, y0, top],
      [xm, y1, top],
    ];
    tiles(ctx, ox, oy, [x0, y0, z], [x0, y1, z], ...ridge, shade(color, 1.1));
    tiles(ctx, ox, oy, [x1, y0, z], [x1, y1, z], ...ridge, shade(color, 0.8));
    line(
      ctx,
      ox,
      oy,
      [
        [x0, y1, z],
        [xm, y1, top],
        [x1, y1, z],
      ],
      board,
      0.6
    );
    if (rise >= 6) {
      panel(
        ctx,
        ox,
        oy,
        "left",
        xm - 0.025,
        xm + 0.025,
        y1,
        z + rise * 0.28,
        z + rise * 0.56,
        shade(wallColor, 0.5)
      );
    }
    line(ctx, ox, oy, ridge, shade(color, 1.22), 0.7);
  }
}

// A roof that comes to a point, as `hipRoof` draws it, with tiles on it
export function tiledHip(
  ctx: Ctx,
  ox: number,
  oy: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  z: number,
  rise: number,
  color: string
) {
  hipRoof(ctx, ox, oy, x0, y0, x1, y1, z, rise, color);
  if (!DETAILED) {
    return;
  }
  const top: Point3 = [(x0 + x1) / 2, (y0 + y1) / 2, z + rise];
  const corners: Point3[] = [
    [x0, y0, z],
    [x1, y0, z],
    [x1, y1, z],
    [x0, y1, z],
  ];
  // In the shades and the order of `hipRoof`
  const shades = [0.7, 0.8, 1, 1.1];
  for (const side of [0, 3, 1, 2]) {
    tiles(
      ctx,
      ox,
      oy,
      corners[side],
      corners[(side + 1) % 4],
      top,
      top,
      shade(color, shades[side])
    );
  }
  if (!snowy(color)) {
    // The hip between the two slopes at the front
    line(ctx, ox, oy, [corners[2], top], shade(color, 1.2), 0.6);
  }
}

// A flat roof has a low wall around it, and what is on the roof is lower
// than the top of that wall
export function deck(
  ctx: Ctx,
  ox: number,
  oy: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  z: number,
  color: string,
  rim = 0.03
) {
  patch(
    ctx,
    ox,
    oy,
    [
      [x0 + rim, y0 + rim, z],
      [x1 - rim, y0 + rim, z],
      [x1 - rim, y1 - rim, z],
      [x0 + rim, y1 - rim, z],
    ],
    shade(color, 0.9)
  );
  // The inside of the wall, along the two edges at the back
  patch(
    ctx,
    ox,
    oy,
    [
      [x0 + rim, y0 + rim, z],
      [x1 - rim, y0 + rim, z],
      [x1 - rim, y0 + rim * 1.6, z],
      [x0 + rim * 1.6, y0 + rim * 1.6, z],
      [x0 + rim * 1.6, y1 - rim, z],
      [x0 + rim, y1 - rim, z],
    ],
    shade(color, 0.72)
  );
}

// The cap and the pot on top of a chimney
export function chimneyPot(
  ctx: Ctx,
  ox: number,
  oy: number,
  x: number,
  y: number,
  z: number
) {
  fine(() => {
    box(
      ctx,
      ox,
      oy,
      x - 0.012,
      y - 0.012,
      x + 0.092,
      y + 0.092,
      z,
      z + 0.8,
      "#cfc9bb"
    );
    cylinder(
      ctx,
      ox,
      oy,
      x + 0.04,
      y + 0.04,
      0.02,
      z + 0.8,
      z + 2.6,
      "#b4533c",
      "#3a2a25"
    );
  });
}

/* ------------------------------------------------------------------------
 * Round things
 * --------------------------------------------------------------------- */

// How wide and how tall a circle on the ground is on the screen
const round = (radius: number) =>
  [radius * Math.SQRT2 * HALF_W, radius * Math.SQRT2 * HALF_H] as const;

// A flat circle, this high above the ground
export function disc(
  ctx: Ctx,
  ox: number,
  oy: number,
  cx: number,
  cy: number,
  radius: number,
  z: number,
  color: string
) {
  if (!DETAILED) {
    return;
  }
  const [px, py] = project(ox, oy, [cx, cy, z]);
  const [rx, ry] = round(radius);
  ctx.beginPath();
  ctx.ellipse(px, py, rx, ry, 0, 0, Math.PI * 2);
  ctx.fillStyle = ink(color);
  ctx.fill();
}

// Bands around the front of a tank or a chimney, at these heights
export function hoops(
  ctx: Ctx,
  ox: number,
  oy: number,
  cx: number,
  cy: number,
  radius: number,
  heights: readonly number[],
  color: string,
  width = 0.4
) {
  if (!DETAILED || castingShadows() || (!FINE && width < MIN_LINE)) {
    return;
  }
  const [rx, ry] = round(radius);
  ctx.strokeStyle = ink(color);
  ctx.lineWidth = width;
  ctx.lineCap = "butt";
  for (const z of heights) {
    const [px, py] = project(ox, oy, [cx, cy, z]);
    ctx.beginPath();
    ctx.ellipse(px, py, rx, ry, 0, 0, Math.PI);
    ctx.stroke();
  }
}

// Lines up the front of a tank or a round tower, evenly around it
export function staves(
  ctx: Ctx,
  ox: number,
  oy: number,
  cx: number,
  cy: number,
  radius: number,
  z0: number,
  z1: number,
  color: string,
  count = 8,
  width = 0.3
) {
  if (!FINE) {
    return;
  }
  const [px, py] = project(ox, oy, [cx, cy, 0]);
  const [rx, ry] = round(radius);
  ctx.strokeStyle = ink(color);
  ctx.lineWidth = width;
  ctx.lineCap = "butt";
  ctx.beginPath();
  for (let index = 1; index < count; index++) {
    const angle = (index / count) * Math.PI;
    const x = px + Math.cos(angle) * rx;
    const y = py + Math.sin(angle) * ry;
    ctx.moveTo(x, y - z0);
    ctx.lineTo(x, y - z1);
  }
  ctx.stroke();
}

// A ladder that goes straight up from a point
export function ladder(
  ctx: Ctx,
  ox: number,
  oy: number,
  x: number,
  y: number,
  z0: number,
  z1: number,
  color = DARK
) {
  if (!FINE) {
    return;
  }
  const [px, py] = project(ox, oy, [x, y, 0]);
  ctx.strokeStyle = ink(color);
  ctx.lineWidth = 0.3;
  ctx.lineCap = "butt";
  ctx.beginPath();
  for (const side of [-0.7, 0.7]) {
    ctx.moveTo(px + side, py - z0);
    ctx.lineTo(px + side, py - z1);
  }
  for (let z = z0 + 1; z < z1; z += 1.3) {
    ctx.moveTo(px - 0.7, py - z);
    ctx.lineTo(px + 0.7, py - z);
  }
  ctx.stroke();
}

// A rail around the top of something round, on posts
export function crown(
  ctx: Ctx,
  ox: number,
  oy: number,
  cx: number,
  cy: number,
  radius: number,
  z: number,
  color = DARK,
  height = 1.6
) {
  if (!FINE) {
    return;
  }
  const [px, py] = project(ox, oy, [cx, cy, z]);
  const [rx, ry] = round(radius);
  ctx.strokeStyle = ink(color);
  ctx.lineWidth = 0.3;
  ctx.lineCap = "butt";
  ctx.beginPath();
  ctx.ellipse(px, py - height, rx, ry, 0, 0, Math.PI * 2);
  for (let index = 0; index < 12; index++) {
    const angle = (index / 12) * Math.PI * 2;
    const x = px + Math.cos(angle) * rx;
    const y = py + Math.sin(angle) * ry;
    ctx.moveTo(x, y);
    ctx.lineTo(x, y - height);
  }
  ctx.stroke();
}

// A roof that comes to a point, on something round
export function coneCap(
  ctx: Ctx,
  ox: number,
  oy: number,
  cx: number,
  cy: number,
  radius: number,
  z: number,
  rise: number,
  color: string
) {
  if (!DETAILED) {
    return;
  }
  const [px, py] = project(ox, oy, [cx, cy, z]);
  const [rx, ry] = round(radius);
  ctx.beginPath();
  ctx.moveTo(px - rx, py);
  ctx.lineTo(px, py - rise);
  ctx.lineTo(px + rx, py);
  ctx.ellipse(px, py, rx, ry, 0, 0, Math.PI);
  ctx.closePath();
  ctx.fillStyle = ink(color);
  ctx.fill();
  // The side away from the light
  ctx.beginPath();
  ctx.moveTo(px, py - rise);
  ctx.lineTo(px + rx, py);
  ctx.ellipse(px, py, rx, ry, 0, 0, Math.PI / 2);
  ctx.closePath();
  ctx.fillStyle = ink(shade(color, 0.78));
  ctx.fill();
}

/* ------------------------------------------------------------------------
 * On a wall
 * --------------------------------------------------------------------- */

// Courses of brick: lines along the wall, and the joints between the
// bricks of every course
export function bricks(
  ctx: Ctx,
  ox: number,
  oy: number,
  side: Side,
  from: number,
  to: number,
  at: number,
  z0: number,
  z1: number,
  color: string
) {
  if (!FINE) {
    return;
  }
  const mortar = lit(side, shade(color, 0.8));
  const every = 1.5;
  courses(ctx, ox, oy, side, from, to, at, z0, z1, mortar, every, 0.25);
  const count = Math.max(2, Math.round((to - from) / 0.07));
  for (let row = 0, z = z0; z < z1 - 0.2; row++, z += every) {
    for (let index = row % 2 ? 0.5 : 1; index < count; index++) {
      const along = from + ((to - from) * index) / count;
      line(
        ctx,
        ox,
        oy,
        [
          onWall(side, along, at, z),
          onWall(side, along, at, Math.min(z1, z + every)),
        ],
        mortar,
        0.2
      );
    }
  }
}

// A door that rolls up, for lorries to back up to
export function shutter(
  ctx: Ctx,
  ox: number,
  oy: number,
  side: Side,
  from: number,
  to: number,
  at: number,
  z0: number,
  z1: number,
  color = "#c3c8cd"
) {
  const steel = lit(side, color);
  panel(ctx, ox, oy, side, from, to, at, z0, z1, shade(steel, 0.6));
  panel(ctx, ox, oy, side, from + 0.012, to - 0.012, at, z0, z1 - 0.5, steel);
  courses(
    ctx,
    ox,
    oy,
    side,
    from + 0.012,
    to - 0.012,
    at,
    z0,
    z1 - 0.5,
    shade(steel, 0.78),
    0.9,
    0.25
  );
}

// Slats over a hole in a wall that lets the air through
export function louvre(
  ctx: Ctx,
  ox: number,
  oy: number,
  side: Side,
  from: number,
  to: number,
  at: number,
  z0: number,
  z1: number,
  color = "#7b8189"
) {
  const steel = lit(side, color);
  panel(ctx, ox, oy, side, from, to, at, z0, z1, shade(steel, 0.55));
  courses(ctx, ox, oy, side, from, to, at, z0 - 0.3, z1, steel, 0.8, 0.3);
}

// A board with a name on it: a few letters, too small to read
export function sign(
  ctx: Ctx,
  ox: number,
  oy: number,
  side: Side,
  from: number,
  to: number,
  at: number,
  z0: number,
  z1: number,
  board: string,
  letters: string
) {
  panel(ctx, ox, oy, side, from, to, at, z0, z1, lit(side, board));
  const margin = Math.min(0.03, (to - from) * 0.12);
  const count = Math.max(2, Math.round((to - from - margin * 2) / 0.035));
  const wide = (to - from - margin * 2) / count;
  const tall = z1 - z0;
  for (let index = 0; index < count; index++) {
    // Words, with a space between them
    if (index % 5 === 3) {
      continue;
    }
    const a = from + margin + index * wide;
    panel(
      ctx,
      ox,
      oy,
      side,
      a,
      a + wide * 0.62,
      at,
      z0 + tall * 0.28,
      z1 - tall * (index % 3 === 1 ? 0.4 : 0.28),
      lit(side, letters)
    );
  }
}

// A pipe that takes the rain down from the roof
export function downpipe(
  ctx: Ctx,
  ox: number,
  oy: number,
  side: Side,
  along: number,
  at: number,
  z0: number,
  z1: number,
  color = "#6f757c"
) {
  line(
    ctx,
    ox,
    oy,
    [onWall(side, along, at, z0), onWall(side, along, at, z1)],
    lit(side, color),
    0.5
  );
}

// A lamp over a door
export function lamp(
  ctx: Ctx,
  ox: number,
  oy: number,
  side: Side,
  along: number,
  at: number,
  z: number
) {
  panel(ctx, ox, oy, side, along - 0.012, along + 0.012, at, z, z + 0.9, DARK);
  panel(
    ctx,
    ox,
    oy,
    side,
    along - 0.008,
    along + 0.008,
    at,
    z - 0.6,
    z,
    "#fbf0b8"
  );
}

// A balcony: a slab that sticks out of the wall, with a rail around it
export function balcony(
  ctx: Ctx,
  ox: number,
  oy: number,
  side: Side,
  from: number,
  to: number,
  at: number,
  z: number,
  color = "#ece7dc",
  reach = 0.05
) {
  extra(() => {
    const [x0, y0, x1, y1] =
      side === "left" ? [from, at, to, at + reach] : [at, from, at + reach, to];
    box(ctx, ox, oy, x0, y0, x1, y1, z - 0.7, z, color);
    const out = at + reach;
    const rail = lit(side, DARK);
    const top = 2.2;
    line(
      ctx,
      ox,
      oy,
      [onWall(side, from, out, z + top), onWall(side, to, out, z + top)],
      rail,
      0.35
    );
    const count = Math.max(2, Math.round((to - from) / 0.03));
    for (let index = 0; index <= count; index++) {
      const along = from + ((to - from) * index) / count;
      line(
        ctx,
        ox,
        oy,
        [onWall(side, along, out, z), onWall(side, along, out, z + top)],
        rail,
        0.2
      );
    }
  });
}

/* ------------------------------------------------------------------------
 * On a roof
 * --------------------------------------------------------------------- */

// A box that cools the air inside, with a fan in the top of it
export function cooler(
  ctx: Ctx,
  ox: number,
  oy: number,
  x: number,
  y: number,
  z: number,
  size = 0.1
) {
  extra(() => {
    box(ctx, ox, oy, x, y, x + size, y + size * 0.8, z, z + 2.2, "#c9ced4");
    disc(
      ctx,
      ox,
      oy,
      x + size / 2,
      y + size * 0.4,
      size * 0.3,
      z + 2.2,
      "#6f757c"
    );
    fine(() =>
      disc(
        ctx,
        ox,
        oy,
        x + size / 2,
        y + size * 0.4,
        size * 0.1,
        z + 2.2,
        "#c9ced4"
      )
    );
    courses(
      ctx,
      ox,
      oy,
      "left",
      x + 0.01,
      x + size - 0.01,
      y + size * 0.8,
      z + 0.2,
      z + 2,
      "#8d9399",
      0.6,
      0.2
    );
  });
}

// A pipe through the roof, with a cap on it
export function vent(
  ctx: Ctx,
  ox: number,
  oy: number,
  x: number,
  y: number,
  z: number,
  height = 1.8
) {
  fine(() => {
    cylinder(ctx, ox, oy, x, y, 0.014, z, z + height, "#a9b1ba");
    cylinder(ctx, ox, oy, x, y, 0.024, z + height, z + height + 0.5, STEEL);
  });
}

// A window in a flat roof
export function skylight(
  ctx: Ctx,
  ox: number,
  oy: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  z: number
) {
  extra(() => {
    box(ctx, ox, oy, x0, y0, x1, y1, z, z + 1, "#dfe3e6", "#9cc3d8");
    const count = Math.max(1, Math.round((x1 - x0) / 0.06));
    for (let index = 1; index < count; index++) {
      const x = x0 + ((x1 - x0) * index) / count;
      line(
        ctx,
        ox,
        oy,
        [
          [x, y0, z + 1],
          [x, y1, z + 1],
        ],
        "#eef2f4",
        0.3
      );
    }
    patch(
      ctx,
      ox,
      oy,
      [
        [x0, y0, z + 1],
        [x0 + (x1 - x0) * 0.5, y0, z + 1],
        [x0, y0 + (y1 - y0) * 0.6, z + 1],
      ],
      "#c3dcea"
    );
  });
}

// Panels that turn sunlight into power, tilted toward the front
export function solar(
  ctx: Ctx,
  ox: number,
  oy: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  z: number
) {
  extra(() => {
    const rise = 2;
    const corners: Point3[] = [
      [x0, y0, z + rise],
      [x1, y0, z + rise],
      [x1, y1, z + 0.4],
      [x0, y1, z + 0.4],
    ];
    quad(ctx, ox, oy, corners, "#2f4a6b");
    const count = Math.max(2, Math.round((x1 - x0) / 0.045));
    for (let index = 1; index < count; index++) {
      const along = index / count;
      line(
        ctx,
        ox,
        oy,
        [
          mix(corners[0], corners[1], along),
          mix(corners[3], corners[2], along),
        ],
        "#8fb0cf",
        0.25
      );
    }
    line(
      ctx,
      ox,
      oy,
      [mix(corners[0], corners[3], 0.5), mix(corners[1], corners[2], 0.5)],
      "#8fb0cf",
      0.25
    );
  });
}

// A tank of water on legs, the way old towers have them
export function waterTank(
  ctx: Ctx,
  ox: number,
  oy: number,
  x: number,
  y: number,
  z: number,
  radius = 0.07
) {
  extra(() => {
    const legs = radius * 0.6;
    if (!FINE) {
      // What it stands on, in one piece
      box(
        ctx,
        ox,
        oy,
        x - legs,
        y - legs,
        x + legs,
        y + legs,
        z,
        z + 2.5,
        DARK
      );
    }
    for (const [dx, dy] of [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ]) {
      line(
        ctx,
        ox,
        oy,
        [
          [x + dx * legs, y + dy * legs, z],
          [x + dx * legs, y + dy * legs, z + 2.5],
        ],
        DARK,
        0.4
      );
    }
    cylinder(ctx, ox, oy, x, y, radius, z + 2.5, z + 8, "#8a6642", "#6b4a2b");
    staves(ctx, ox, oy, x, y, radius, z + 2.5, z + 8, "#6b4a2b", 7, 0.25);
    hoops(ctx, ox, oy, x, y, radius, [z + 4, z + 6.5], DARK, 0.3);
    coneCap(ctx, ox, oy, x, y, radius * 1.1, z + 8, 3, "#6f757c");
  });
}

// A dish that points at the sky
export function dish(
  ctx: Ctx,
  ox: number,
  oy: number,
  x: number,
  y: number,
  z: number
) {
  if (!FINE) {
    return;
  }
  const [px, py] = project(ox, oy, [x, y, z]);
  ctx.strokeStyle = ink(DARK);
  ctx.lineWidth = 0.4;
  ctx.beginPath();
  ctx.moveTo(px, py);
  ctx.lineTo(px, py - 2.2);
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(px + 0.6, py - 3, 1.9, 1.3, -0.6, 0, Math.PI * 2);
  ctx.fillStyle = ink("#e3e6e8");
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(px + 0.9, py - 3.2, 1.1, 0.7, -0.6, 0, Math.PI * 2);
  ctx.fillStyle = ink("#b9bec4");
  ctx.fill();
}

// A thin mast with a few bars across it
export function aerial(
  ctx: Ctx,
  ox: number,
  oy: number,
  x: number,
  y: number,
  z: number,
  height = 6
) {
  if (!FINE) {
    return;
  }
  const [px, py] = project(ox, oy, [x, y, z]);
  ctx.strokeStyle = ink(DARK);
  ctx.lineWidth = 0.3;
  ctx.lineCap = "butt";
  ctx.beginPath();
  ctx.moveTo(px, py);
  ctx.lineTo(px, py - height);
  for (const [up, half] of [
    [0.55, 1.6],
    [0.75, 1.2],
    [0.92, 0.8],
  ]) {
    ctx.moveTo(px - half, py - height * up);
    ctx.lineTo(px + half, py - height * up);
  }
  ctx.stroke();
}

// A rail on posts, from point to point
export function railing(
  ctx: Ctx,
  ox: number,
  oy: number,
  points: readonly Point3[],
  color = DARK,
  height = 1.8,
  every = 0.06
) {
  if (!DETAILED) {
    return;
  }
  const lift = (point: Point3, by: number): Point3 => [
    point[0],
    point[1],
    point[2] + by,
  ];
  line(
    ctx,
    ox,
    oy,
    points.map((point) => lift(point, height)),
    color,
    0.35
  );
  line(
    ctx,
    ox,
    oy,
    points.map((point) => lift(point, height / 2)),
    color,
    0.2
  );
  for (let index = 0; index + 1 < points.length; index++) {
    const [a, b] = [points[index], points[index + 1]];
    const count = Math.max(
      1,
      Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / every)
    );
    for (let post = 0; post <= count; post++) {
      const at = mix(a, b, post / count);
      line(ctx, ox, oy, [at, lift(at, height)], color, 0.3);
    }
  }
}

// The door to the stairs, in a little house of its own on the roof
export function stairhead(
  ctx: Ctx,
  ox: number,
  oy: number,
  x: number,
  y: number,
  z: number,
  color: string
) {
  extra(() => {
    box(
      ctx,
      ox,
      oy,
      x,
      y,
      x + 0.14,
      y + 0.12,
      z,
      z + 4,
      color,
      shade(color, 0.8)
    );
    panel(
      ctx,
      ox,
      oy,
      "left",
      x + 0.04,
      x + 0.1,
      y + 0.12,
      z,
      z + 3.2,
      "#55595f"
    );
    box(
      ctx,
      ox,
      oy,
      x - 0.01,
      y - 0.01,
      x + 0.15,
      y + 0.13,
      z + 4,
      z + 4.6,
      shade(color, 0.9)
    );
  });
}

/* ------------------------------------------------------------------------
 * On the ground
 * --------------------------------------------------------------------- */

// A flat patch of ground: shadows fall on it, like on the rest of a yard
export function lay(
  ctx: Ctx,
  ox: number,
  oy: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: string
) {
  if (!DETAILED) {
    return;
  }
  quad(
    ctx,
    ox,
    oy,
    [
      [x0, y0, 0],
      [x1, y0, 0],
      [x1, y1, 0],
      [x0, y1, 0],
    ],
    color
  );
}

// The joints between the slabs that a yard is paved with
export function joints(
  ctx: Ctx,
  ox: number,
  oy: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: string,
  every = 0.25
) {
  if (!FINE) {
    return;
  }
  const thin = 0.008;
  for (let x = x0 + every; x < x1 - 0.02; x += every) {
    lay(ctx, ox, oy, x - thin, y0, x + thin, y1, color);
  }
  for (let y = y0 + every; y < y1 - 0.02; y += every) {
    lay(ctx, ox, oy, x0, y - thin, x1, y + thin, color);
  }
}

// A narrow track, for the tubs of a mine: two rails on sleepers
export function track(
  ctx: Ctx,
  ox: number,
  oy: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number
) {
  if (!FINE) {
    return;
  }
  const alongX = x1 - x0 > y1 - y0;
  const length = alongX ? x1 - x0 : y1 - y0;
  const count = Math.max(2, Math.round(length / 0.06));
  for (let index = 0; index < count; index++) {
    const at = (index + 0.3) / count;
    if (alongX) {
      const x = x0 + length * at;
      lay(ctx, ox, oy, x, y0, x + 0.02, y1, "#6b5a45");
    } else {
      const y = y0 + length * at;
      lay(ctx, ox, oy, x0, y, x1, y + 0.02, "#6b5a45");
    }
  }
  const thin = 0.01;
  if (alongX) {
    const inset = (y1 - y0) * 0.22;
    lay(ctx, ox, oy, x0, y0 + inset - thin, x1, y0 + inset + thin, "#b9bec4");
    lay(ctx, ox, oy, x0, y1 - inset - thin, x1, y1 - inset + thin, "#b9bec4");
  } else {
    const inset = (x1 - x0) * 0.22;
    lay(ctx, ox, oy, x0 + inset - thin, y0, x0 + inset + thin, y1, "#b9bec4");
    lay(ctx, ox, oy, x1 - inset - thin, y0, x1 - inset + thin, y1, "#b9bec4");
  }
}

// A fence between two points on the ground: posts, and two rails or wire
export function fence(
  ctx: Ctx,
  ox: number,
  oy: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color = "#8a8478",
  height = 2.6
) {
  railing(
    ctx,
    ox,
    oy,
    [
      [x0, y0, 0],
      [x1, y1, 0],
    ],
    color,
    height,
    0.09
  );
}

// A wooden crate, with boards nailed across it
export function crate(
  ctx: Ctx,
  ox: number,
  oy: number,
  x: number,
  y: number,
  size: number,
  z = 0,
  color = "#c9a36b"
) {
  extra(() => {
    const height = size * 22;
    box(ctx, ox, oy, x, y, x + size, y + size, z, z + height, color);
    const dark = shade(color, 0.62);
    line(
      ctx,
      ox,
      oy,
      [
        [x, y + size, z],
        [x + size, y + size, z + height],
      ],
      dark,
      0.3
    );
    line(
      ctx,
      ox,
      oy,
      [
        [x + size, y, z + height],
        [x + size, y + size, z],
      ],
      shade(dark, 0.8),
      0.3
    );
    line(
      ctx,
      ox,
      oy,
      [
        [x + size / 2, y, z + height],
        [x + size / 2, y + size, z + height],
      ],
      shade(color, 0.85),
      0.3
    );
  });
}

// Goods on pallets: layers of boxes, with a gap between every two
export function pallets(
  ctx: Ctx,
  ox: number,
  oy: number,
  x: number,
  y: number,
  layers: number,
  color: string,
  size = 0.14
) {
  extra(() => {
    for (let layer = 0; layer < layers; layer++) {
      const z = layer * 3.4;
      box(ctx, ox, oy, x, y, x + size, y + size, z, z + 0.7, "#a67c52");
      box(
        ctx,
        ox,
        oy,
        x + 0.008,
        y + 0.008,
        x + size - 0.008,
        y + size - 0.008,
        z + 0.7,
        z + 3.4,
        layer % 2 ? shade(color, 0.93) : color
      );
      line(
        ctx,
        ox,
        oy,
        [
          [x + size / 2, y + size - 0.008, z + 0.7],
          [x + size / 2, y + size - 0.008, z + 3.4],
        ],
        shade(color, 0.66),
        0.25
      );
      line(
        ctx,
        ox,
        oy,
        [
          [x + size - 0.008, y + size / 2, z + 0.7],
          [x + size - 0.008, y + size / 2, z + 3.4],
        ],
        shade(color, 0.5),
        0.25
      );
    }
  });
}

// A drum, standing on its end
export function barrel(
  ctx: Ctx,
  ox: number,
  oy: number,
  x: number,
  y: number,
  color: string,
  z = 0
) {
  extra(() => {
    cylinder(ctx, ox, oy, x, y, 0.034, z, z + 3.2, color, shade(color, 1.2));
    hoops(ctx, ox, oy, x, y, 0.034, [z + 1, z + 2.2], shade(color, 0.6), 0.25);
  });
}

// A lamp on a post
export function lamppost(
  ctx: Ctx,
  ox: number,
  oy: number,
  x: number,
  y: number,
  height = 9
) {
  if (!FINE) {
    return;
  }
  const [px, py] = project(ox, oy, [x, y, 0]);
  ctx.strokeStyle = ink(DARK);
  ctx.lineWidth = 0.45;
  ctx.lineCap = "butt";
  ctx.beginPath();
  ctx.moveTo(px, py);
  ctx.lineTo(px, py - height);
  ctx.lineTo(px + 1.6, py - height - 0.4);
  ctx.stroke();
  ctx.fillStyle = ink("#fbf0b8");
  ctx.fillRect(px + 0.8, py - height - 0.3, 1.2, 0.6);
}

// A bench to sit on
export function bench(
  ctx: Ctx,
  ox: number,
  oy: number,
  x: number,
  y: number,
  alongX = true
) {
  fine(() => {
    const [w, d] = alongX ? [0.1, 0.03] : [0.03, 0.1];
    box(ctx, ox, oy, x, y, x + w, y + d, 0.6, 1.1, "#a67c52");
    if (alongX) {
      box(ctx, ox, oy, x, y, x + w, y + 0.008, 1.1, 2.1, "#8a6642");
    } else {
      box(ctx, ox, oy, x, y, x + 0.008, y + d, 1.1, 2.1, "#8a6642");
    }
  });
}

// A lorry or a van, parked. `alongX` is the way it points.
export function lorry(
  ctx: Ctx,
  ox: number,
  oy: number,
  x: number,
  y: number,
  alongX: boolean,
  color: string,
  load = "#e9e7df"
) {
  extra(() => {
    const [long, wide] = [0.3, 0.11];
    const cab = 0.09;
    if (alongX) {
      box(ctx, ox, oy, x, y, x + long - cab, y + wide, 1, 5.6, load);
      box(
        ctx,
        ox,
        oy,
        x + long - cab + 0.01,
        y + 0.005,
        x + long,
        y + wide - 0.005,
        1,
        4.4,
        color
      );
      panel(
        ctx,
        ox,
        oy,
        "right",
        y + 0.02,
        y + wide - 0.02,
        x + long,
        2.6,
        4,
        shade(GLASS, 0.7)
      );
      panel(
        ctx,
        ox,
        oy,
        "left",
        x + long - cab + 0.025,
        x + long - 0.012,
        y + wide - 0.005,
        2.6,
        4,
        GLASS
      );
      for (const wheel of [x + 0.04, x + long - 0.07]) {
        panel(
          ctx,
          ox,
          oy,
          "left",
          wheel,
          wheel + 0.045,
          y + wide,
          0,
          1.3,
          "#26272a"
        );
      }
    } else {
      box(ctx, ox, oy, x, y, x + wide, y + long - cab, 1, 5.6, load);
      box(
        ctx,
        ox,
        oy,
        x + 0.005,
        y + long - cab + 0.01,
        x + wide - 0.005,
        y + long,
        1,
        4.4,
        color
      );
      panel(
        ctx,
        ox,
        oy,
        "left",
        x + 0.02,
        x + wide - 0.02,
        y + long,
        2.6,
        4,
        GLASS
      );
      panel(
        ctx,
        ox,
        oy,
        "right",
        y + long - cab + 0.025,
        y + long - 0.012,
        x + wide - 0.005,
        2.6,
        4,
        shade(GLASS, 0.7)
      );
      for (const wheel of [y + 0.04, y + long - 0.07]) {
        panel(
          ctx,
          ox,
          oy,
          "right",
          wheel,
          wheel + 0.045,
          x + wide,
          0,
          1.3,
          "#1f2023"
        );
      }
    }
  });
}

// A car, parked
export function car(
  ctx: Ctx,
  ox: number,
  oy: number,
  x: number,
  y: number,
  alongX: boolean,
  color: string
) {
  extra(() => {
    const [long, wide] = [0.15, 0.075];
    const [w, d] = alongX ? [long, wide] : [wide, long];
    box(ctx, ox, oy, x, y, x + w, y + d, 0.5, 1.9, color);
    const [cx0, cy0, cx1, cy1] = alongX
      ? [x + 0.035, y + 0.006, x + long - 0.04, y + wide - 0.006]
      : [x + 0.006, y + 0.035, x + wide - 0.006, y + long - 0.04];
    box(
      ctx,
      ox,
      oy,
      cx0,
      cy0,
      cx1,
      cy1,
      1.9,
      3.1,
      shade(GLASS, 0.75),
      shade(color, 1.1)
    );
    panel(
      ctx,
      ox,
      oy,
      "left",
      cx0 + 0.008,
      cx1 - 0.008,
      cy1,
      2.05,
      2.95,
      GLASS
    );
    panel(
      ctx,
      ox,
      oy,
      "right",
      cy0 + 0.008,
      cy1 - 0.008,
      cx1,
      2.05,
      2.95,
      shade(GLASS, 0.8)
    );
  });
}

// A flag on a pole
export function flag(
  ctx: Ctx,
  ox: number,
  oy: number,
  x: number,
  y: number,
  z: number,
  height: number,
  color: string
) {
  if (!DETAILED) {
    return;
  }
  const [px, py] = project(ox, oy, [x, y, z]);
  ctx.strokeStyle = ink("#55595f");
  ctx.lineWidth = 0.5;
  ctx.lineCap = "butt";
  ctx.beginPath();
  ctx.moveTo(px, py);
  ctx.lineTo(px, py - height);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(px, py - height);
  ctx.lineTo(px + 5, py - height + 1.4);
  ctx.lineTo(px, py - height + 3);
  ctx.closePath();
  ctx.fillStyle = ink(color);
  ctx.fill();
}
