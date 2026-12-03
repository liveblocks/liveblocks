import { TILE_H, TILE_W } from "../constants";
import { currentTheme, ink, outline, paintSilhouettes } from "./theme";

// The map is drawn in a classic 2:1 isometric projection. Tile coordinates
// (x, y) grow toward the bottom right and bottom left of the screen, and z is
// a height in pixels.
export const HALF_W = TILE_W / 2;
export const HALF_H = TILE_H / 2;

export type Ctx = CanvasRenderingContext2D;
export type Point3 = readonly [x: number, y: number, z: number];

export function worldX(x: number, y: number) {
  return (x - y) * HALF_W;
}

export function worldY(x: number, y: number) {
  return (x + y) * HALF_H;
}

// Inverse of worldX / worldY: the (fractional) tile under a point
export function tileAt(wx: number, wy: number) {
  return {
    x: (wx / HALF_W + wy / HALF_H) / 2,
    y: (wy / HALF_H - wx / HALF_W) / 2,
  };
}

const shadeCache = new Map<string, string>();

// Darkens (factor < 1) or lightens (factor > 1) a #rrggbb color
export function shade(color: string, factor: number) {
  const key = `${color}${factor.toFixed(2)}`;
  const cached = shadeCache.get(key);
  if (cached) {
    return cached;
  }
  const value = parseInt(color.slice(1), 16);
  const channels = [(value >> 16) & 255, (value >> 8) & 255, value & 255].map(
    (channel) =>
      Math.round(
        factor <= 1
          ? channel * factor
          : channel + (255 - channel) * Math.min(1, factor - 1)
      )
  );
  // A #rrggbb color again, so the result can be shaded further
  const result = `#${channels
    .map((channel) => channel.toString(16).padStart(2, "0"))
    .join("")}`;
  shadeCache.set(key, result);
  return result;
}

// In themes with sunlight, what stands on the map is drawn a second time, as
// the shadow that it casts on the ground. The same code draws both. While
// shadows are cast, the shapes in this file don't draw themselves on the
// canvas that they are given: they draw where their shadow falls, on the
// canvas that the shadows are for. Whatever else is drawn then goes to a
// canvas that nobody looks at, so only these shapes have a shadow.
let casting: Ctx | null = null;

// Where the shadow of a point falls: this far to the right and down the
// screen for every pixel that it is above the ground. The sun is low and on
// the left, the side of the walls that are painted light. It is also a
// little behind what it shines on, so that a shadow falls in front of its
// building, where it can be seen.
export const SHADOW_X = 1.1;
export const SHADOW_Y = 0.34;
const SHADOW = "#10183a";
// How dark a shadow is
export const SHADOW_ALPHA = 0.5;
// How far the edge of a shadow is spread out, in world pixels: an edge is
// neither a hard line nor a blur
export const SHADOW_SOFT = 0.6;

// Where the copies of a picture go that add up to that picture with soft
// edges: this many times as far from the middle as the edges are spread out
const SPREAD = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [0.4, 0.4],
  [-0.4, 0.4],
  [0.4, -0.4],
  [-0.4, -0.4],
];
// When the edges are spread out by less than this many pixels, four copies
// do as well as eight
const SPREAD_FEW = 1.5;
const SPREAD_FOUR = [
  [0.57, 0.57],
  [-0.57, 0.57],
  [0.57, -0.57],
  [-0.57, -0.57],
];

// Makes `onto` a copy of `picture`, which is as big, with what is in it
// spread out by `radius` of its pixels. No browser is asked to blur
// anything: not every one can, on a canvas.
export function soften(onto: Ctx, picture: HTMLCanvasElement, radius: number) {
  const spread = radius < SPREAD_FEW ? SPREAD_FOUR : SPREAD;
  onto.save();
  onto.setTransform(1, 0, 0, 1, 0, 0);
  onto.clearRect(0, 0, picture.width, picture.height);
  onto.globalCompositeOperation = "lighter";
  onto.globalAlpha = 1 / spread.length;
  for (const [x, y] of spread) {
    onto.drawImage(picture, x * radius, y * radius);
  }
  onto.restore();
}

// What is this low doesn't cast a shadow: a platform, the bed of a railway
const SHADOW_MIN = 1.5;

// A sprite can have ground of its own, like the yard of an industry. It is
// painted over the shadows on the map, so the shadows that fall on it have
// to be painted on the sprite. To find that ground, the sprite is drawn on
// a canvas where everything rubs out what is under it, except for the
// shapes that lie on the ground: what is left is the ground that shows.
let grounding = false;
let grounded = false;

// Leaves on `ctx` the ground among everything that `draw` draws on it, and
// tells if there is any
export function findGround(ctx: Ctx, draw: () => void) {
  grounding = true;
  grounded = false;
  ctx.save();
  ctx.globalCompositeOperation = "destination-out";
  try {
    draw();
  } finally {
    ctx.restore();
    grounding = false;
  }
  return grounded;
}

// Draws the shadows of everything that `draw` draws, on `onto`
export function castShadows(onto: Ctx, draw: () => void) {
  const previous = casting;
  casting = onto;
  try {
    draw();
  } finally {
    casting = previous;
  }
}

type Spot = readonly [x: number, y: number];

function shadowOf(ox: number, oy: number, [x, y, z]: Point3): Spot {
  return [
    ox + (x - y) * HALF_W + z * SHADOW_X,
    oy + (x + y) * HALF_H + z * SHADOW_Y,
  ];
}

// Which way the path from a to b to c turns: more than zero is one way,
// less the other
const turn = (a: Spot, b: Spot, c: Spot) =>
  (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

// The smallest outline that has all of these points in it
function around(points: Spot[]) {
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const hull: Spot[] = [];
  for (const half of [points, [...points].reverse()]) {
    const start = hull.length;
    for (const point of half) {
      while (
        hull.length >= start + 2 &&
        turn(hull[hull.length - 2], hull[hull.length - 1], point) <= 0
      ) {
        hull.pop();
      }
      hull.push(point);
    }
    hull.pop();
  }
  return hull;
}

// The shadow of a shape with these corners. A flat shape casts the shadow
// of its outline. A solid one casts that of everything between its
// corners: the smallest outline that has all of their shadows in it.
export function cast(
  ox: number,
  oy: number,
  corners: readonly Point3[],
  solid = false
) {
  const onto = casting;
  if (!onto || corners.every((corner) => corner[2] < SHADOW_MIN)) {
    return;
  }
  let points = corners.map((corner) => shadowOf(ox, oy, corner));
  if (solid) {
    points = around(points);
  }
  onto.beginPath();
  points.forEach(([x, y], index) =>
    index === 0 ? onto.moveTo(x, y) : onto.lineTo(x, y)
  );
  onto.closePath();
  onto.fillStyle = SHADOW;
  onto.fill();
}

// Nothing that stands upright is this many pixels wide or tall
const UPRIGHT_REACH = 1000;

// Draws something that stands upright at a point of the screen, like a
// tree: a flat picture, of which every pixel is as high above the ground as
// it is above that point. Its shadow is the same picture, laid down on the
// ground. What is drawn below the point has no shadow: it is on the ground.
export function upright(
  ctx: Ctx,
  x: number,
  y: number,
  draw: (ctx: Ctx) => void
) {
  const onto = casting;
  if (!onto) {
    draw(ctx);
    return;
  }
  onto.save();
  onto.transform(1, 0, -SHADOW_X, -SHADOW_Y, SHADOW_X * y, (1 + SHADOW_Y) * y);
  onto.beginPath();
  onto.rect(
    x - UPRIGHT_REACH,
    y - UPRIGHT_REACH,
    UPRIGHT_REACH * 2,
    UPRIGHT_REACH
  );
  onto.clip();
  paintSilhouettes(SHADOW);
  try {
    draw(onto);
  } finally {
    paintSilhouettes(null);
    onto.restore();
  }
}

function trace(ctx: Ctx, ox: number, oy: number, points: readonly Point3[]) {
  ctx.beginPath();
  for (let i = 0; i < points.length; i++) {
    const [x, y, z] = points[i];
    const px = ox + (x - y) * HALF_W;
    const py = oy + (x + y) * HALF_H - z;
    if (i === 0) {
      ctx.moveTo(px, py);
    } else {
      ctx.lineTo(px, py);
    }
  }
  ctx.closePath();
}

// Fills a polygon given in tile coordinates. (ox, oy) is where the tile-space
// origin sits on the canvas.
export function quad(
  ctx: Ctx,
  ox: number,
  oy: number,
  points: readonly Point3[],
  fill: string
) {
  if (casting) {
    cast(ox, oy, points);
    return;
  }
  const lies = grounding && points.every((point) => point[2] < SHADOW_MIN);
  if (lies) {
    grounded = true;
    ctx.globalCompositeOperation = "source-over";
  }
  trace(ctx, ox, oy, points);
  ctx.fillStyle = ink(fill);
  ctx.fill();
  outline(ctx);
  if (lies) {
    ctx.globalCompositeOperation = "destination-out";
  }
}

// A thin bar from one point to another, like a pipe, a rope or a leg of a
// pylon. Its shadow is as thin.
export function strut(
  ctx: Ctx,
  ox: number,
  oy: number,
  from: Point3,
  to: Point3,
  width: number,
  color: string
) {
  const onto = casting ?? ctx;
  const [a, b] = [from, to].map(
    (point): Spot =>
      casting
        ? shadowOf(ox, oy, point)
        : [
            ox + (point[0] - point[1]) * HALF_W,
            oy + (point[0] + point[1]) * HALF_H - point[2],
          ]
  );
  onto.beginPath();
  onto.moveTo(a[0], a[1]);
  onto.lineTo(b[0], b[1]);
  onto.strokeStyle = casting ? SHADOW : ink(color);
  onto.lineWidth = width;
  onto.stroke();
}

// An axis-aligned block, lit from the left
export function box(
  ctx: Ctx,
  ox: number,
  oy: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  z0: number,
  z1: number,
  color: string,
  topColor = color
) {
  if (casting) {
    cast(
      ox,
      oy,
      [z0, z1].flatMap((z): Point3[] => [
        [x0, y0, z],
        [x1, y0, z],
        [x1, y1, z],
        [x0, y1, z],
      ]),
      true
    );
    return;
  }
  quad(
    ctx,
    ox,
    oy,
    [
      [x0, y1, z1],
      [x1, y1, z1],
      [x1, y1, z0],
      [x0, y1, z0],
    ],
    shade(color, 0.84)
  );
  quad(
    ctx,
    ox,
    oy,
    [
      [x1, y0, z1],
      [x1, y1, z1],
      [x1, y1, z0],
      [x1, y0, z0],
    ],
    shade(color, 0.66)
  );
  quad(
    ctx,
    ox,
    oy,
    [
      [x0, y0, z1],
      [x1, y0, z1],
      [x1, y1, z1],
      [x0, y1, z1],
    ],
    topColor
  );
}

// A pitched roof sitting on top of a block
export function gableRoof(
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
  const top = z + rise;
  if (casting) {
    const xm = (x0 + x1) / 2;
    const ym = (y0 + y1) / 2;
    cast(
      ox,
      oy,
      [
        [x0, y0, z],
        [x1, y0, z],
        [x1, y1, z],
        [x0, y1, z],
        ridgeAlongX ? [x0, ym, top] : [xm, y0, top],
        ridgeAlongX ? [x1, ym, top] : [xm, y1, top],
      ],
      true
    );
    return;
  }
  if (ridgeAlongX) {
    const ym = (y0 + y1) / 2;
    quad(
      ctx,
      ox,
      oy,
      [
        [x0, y0, z],
        [x1, y0, z],
        [x1, ym, top],
        [x0, ym, top],
      ],
      shade(color, 0.7)
    );
    quad(
      ctx,
      ox,
      oy,
      [
        [x1, y0, z],
        [x1, y1, z],
        [x1, ym, top],
      ],
      shade(wallColor, 0.66)
    );
    quad(
      ctx,
      ox,
      oy,
      [
        [x0, ym, top],
        [x1, ym, top],
        [x1, y1, z],
        [x0, y1, z],
      ],
      color
    );
  } else {
    const xm = (x0 + x1) / 2;
    quad(
      ctx,
      ox,
      oy,
      [
        [x0, y0, z],
        [x0, y1, z],
        [xm, y1, top],
        [xm, y0, top],
      ],
      shade(color, 1.1)
    );
    quad(
      ctx,
      ox,
      oy,
      [
        [x0, y1, z],
        [x1, y1, z],
        [xm, y1, top],
      ],
      shade(wallColor, 0.84)
    );
    quad(
      ctx,
      ox,
      oy,
      [
        [xm, y0, top],
        [xm, y1, top],
        [x1, y1, z],
        [x1, y0, z],
      ],
      shade(color, 0.8)
    );
  }
}

// A roof that slopes up from all four sides of a block to a point
export function hipRoof(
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
  const top: Point3 = [(x0 + x1) / 2, (y0 + y1) / 2, z + rise];
  const corners: Point3[] = [
    [x0, y0, z],
    [x1, y0, z],
    [x1, y1, z],
    [x0, y1, z],
  ];
  if (casting) {
    cast(ox, oy, [...corners, top], true);
    return;
  }
  // The two sides at the back first, then the two at the front
  const shades = [0.7, 0.8, 1, 1.1];
  for (const side of [0, 3, 1, 2]) {
    quad(
      ctx,
      ox,
      oy,
      [corners[side], corners[(side + 1) % 4], top],
      shade(color, shades[side])
    );
  }
}

export const GLASS = "#5d7f9c";

// A band of windows on the left (y-facing) or right (x-facing) side of a block
export function windowBand(
  ctx: Ctx,
  ox: number,
  oy: number,
  side: "left" | "right",
  from: number,
  to: number,
  at: number,
  z0: number,
  z1: number,
  color: string
) {
  const points: Point3[] =
    side === "left"
      ? [
          [from, at, z1],
          [to, at, z1],
          [to, at, z0],
          [from, at, z0],
        ]
      : [
          [at, from, z1],
          [at, to, z1],
          [at, to, z0],
          [at, from, z0],
        ];

  if (casting) {
    // The wall that the windows are in has a shadow already
    return;
  }
  // In themes where it is dark, the lights are on behind most windows.
  // Which ones only depends on where the window is, so a building looks
  // the same every time it's drawn.
  const { lights } = currentTheme();
  if (
    lights &&
    color === GLASS &&
    Math.floor(from * 97 + at * 57 + z0 * 13) % 5 < 3
  ) {
    trace(ctx, ox, oy, points);
    ctx.fillStyle = lights;
    ctx.fill();
    return;
  }
  quad(ctx, ox, oy, points, color);
}

export function cylinder(
  ctx: Ctx,
  ox: number,
  oy: number,
  cx: number,
  cy: number,
  radius: number,
  z0: number,
  z1: number,
  color: string,
  topColor = shade(color, 1.25)
) {
  const px = ox + (cx - cy) * HALF_W;
  const bottom = oy + (cx + cy) * HALF_H - z0;
  const top = oy + (cx + cy) * HALF_H - z1;
  // A circle on the ground projects to an ellipse twice as wide as it is tall
  const rx = radius * Math.SQRT2 * HALF_W;
  const ry = radius * Math.SQRT2 * HALF_H;
  if (casting) {
    const around: Point3[] = [];
    for (let step = 0; step < 12; step++) {
      const angle = (step * Math.PI) / 6;
      const x = cx + radius * Math.cos(angle);
      const y = cy + radius * Math.sin(angle);
      around.push([x, y, z0], [x, y, z1]);
    }
    cast(ox, oy, around, true);
    return;
  }

  const gradient = ctx.createLinearGradient(px - rx, 0, px + rx, 0);
  gradient.addColorStop(0, ink(shade(color, 0.92)));
  gradient.addColorStop(1, ink(shade(color, 0.62)));

  ctx.beginPath();
  ctx.moveTo(px - rx, top);
  ctx.lineTo(px - rx, bottom);
  ctx.ellipse(px, bottom, rx, ry, 0, Math.PI, 0, true);
  ctx.lineTo(px + rx, top);
  ctx.closePath();
  ctx.fillStyle = gradient;
  ctx.fill();
  outline(ctx);

  ctx.beginPath();
  ctx.ellipse(px, top, rx, ry, 0, 0, Math.PI * 2);
  ctx.fillStyle = ink(topColor);
  ctx.fill();
  outline(ctx);
}

// How many pixels up the screen something is that is as high as a tile is
// long: the map is seen from as far above as makes a tile half as tall on
// the screen as it is wide
export const TILE_RISE = Math.sqrt(2 * (HALF_W ** 2 - HALF_H ** 2));

// What stands on a slope, like a vehicle on the ramp of a bridge, is drawn
// tilted: turned around (x, y) on the ground, nose up for a slope that
// rises in the direction (dx, dy)
let slope: {
  x: number;
  y: number;
  dx: number;
  dy: number;
  cos: number;
  sin: number;
} | null = null;

// Draws everything that `draw` draws with `orientedBox` on a slope that is
// `rise` pixels higher for every tile in the direction (dx, dy)
export function onSlope(
  x: number,
  y: number,
  dx: number,
  dy: number,
  rise: number,
  draw: () => void
) {
  if (rise === 0) {
    draw();
    return;
  }
  const angle = Math.atan2(rise, TILE_RISE);
  slope = { x, y, dx, dy, cos: Math.cos(angle), sin: Math.sin(angle) };
  try {
    draw();
  } finally {
    slope = null;
  }
}

// Where a point `z` pixels above (x, y) is on that slope
function tilted(x: number, y: number, z: number): Point3 {
  if (!slope) {
    return [x, y, z];
  }
  const { dx, dy, cos, sin } = slope;
  const ahead = ((x - slope.x) * dx + (y - slope.y) * dy) * TILE_RISE;
  const moved = (ahead * cos - z * sin - ahead) / TILE_RISE;
  return [x + dx * moved, y + dy * moved, ahead * sin + z * cos];
}

// A block rotated to face any direction (dx, dy), used for vehicles. Only
// the sides that face the camera are drawn.
export function orientedBox(
  ctx: Ctx,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
  length: number,
  width: number,
  z0: number,
  z1: number,
  color: string,
  topColor = color
) {
  const hx = (dx * length) / 2;
  const hy = (dy * length) / 2;
  const wx = (-dy * width) / 2;
  const wy = (dx * width) / 2;

  const corners = [
    [cx + hx + wx, cy + hy + wy],
    [cx + hx - wx, cy + hy - wy],
    [cx - hx - wx, cy - hy - wy],
    [cx - hx + wx, cy - hy + wy],
  ];
  // Outward normal of the side between corner i and corner i + 1
  const normals = [
    [dx, dy],
    [dy, -dx],
    [-dx, -dy],
    [-dy, dx],
  ];

  if (casting) {
    cast(
      0,
      0,
      [z0, z1].flatMap((z) => corners.map(([x, y]): Point3 => [x, y, z])),
      true
    );
    return;
  }
  if (z1 > z0) {
    for (let i = 0; i < 4; i++) {
      const [nx, ny] = normals[i];
      if (nx + ny <= 0.001) {
        continue;
      }
      const a = corners[i];
      const b = corners[(i + 1) % 4];
      quad(
        ctx,
        0,
        0,
        [
          tilted(a[0], a[1], z1),
          tilted(b[0], b[1], z1),
          tilted(b[0], b[1], z0),
          tilted(a[0], a[1], z0),
        ],
        shade(color, 0.75 + 0.09 * (ny - nx))
      );
    }
  }

  quad(
    ctx,
    0,
    0,
    corners.map(([x, y]) => tilted(x, y, z1)),
    topColor
  );
}

// A solid that is the same all the way across, like a wedge: the nose of a
// fast train. `profile` is its outline seen from the side, as how far ahead
// of (cx, cy) each corner is, in tiles, and how high, in pixels. Only the
// faces that the camera sees are drawn, each as light as the way it faces:
// a slope is lighter the flatter it is.
export function orientedProfile(
  ctx: Ctx,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
  width: number,
  profile: readonly (readonly [along: number, z: number])[],
  color: string,
  topColor = color
) {
  const wx = (-dy * width) / 2;
  const wy = (dx * width) / 2;
  const at = ([along, z]: readonly [number, number], side: number) =>
    tilted(cx + dx * along + wx * side, cy + dy * along + wy * side, z);

  if (casting) {
    cast(
      0,
      0,
      [1, -1].flatMap((side) => profile.map((corner) => at(corner, side))),
      true
    );
    return;
  }

  // Which way around the outline goes
  let area = 0;
  profile.forEach(([along, z], index) => {
    const next = profile[(index + 1) % profile.length];
    area += along * next[1] - next[0] * z;
  });
  const turn = area > 0 ? 1 : -1;

  for (const side of [1, -1]) {
    const nx = -dy * side;
    const ny = dx * side;
    if (nx + ny > 0.001) {
      quad(
        ctx,
        0,
        0,
        profile.map((corner) => at(corner, side)),
        shade(color, 0.75 + 0.09 * (ny - nx))
      );
    }
  }
  profile.forEach((from, index) => {
    const to = profile[(index + 1) % profile.length];
    const run = (to[0] - from[0]) * TILE_RISE;
    const rise = to[1] - from[1];
    const length = Math.hypot(run, rise);
    if (length === 0) {
      return;
    }
    // How much the face looks ahead, and how much up. The camera looks
    // down on the map from where x and y are highest.
    const ahead = (turn * rise) / length;
    const up = (-turn * run) / length;
    if (ahead * (dx + dy) * TILE_RISE + up * TILE_H <= 0.001) {
      return;
    }
    const wall = 0.75 + 0.09 * Math.sign(ahead) * (dy - dx);
    quad(
      ctx,
      0,
      0,
      [at(from, 1), at(to, 1), at(to, -1), at(from, -1)],
      up > 0.999
        ? topColor
        : shade(color, up > 0 ? wall + (1 - wall) * up : wall)
    );
  });
}

// One ring of a tube: how far ahead of the middle it is, in tiles, how high
// its own middle is, in pixels, and half of how wide and how tall it is, in
// tiles and in pixels
export type Ring = readonly [
  along: number,
  z: number,
  width: number,
  height: number,
];

// A body that is round all the way along, like the fuselage of a plane: a
// tube that goes from one ring to the next, from the front to the back. A
// ring with no width is a point, which makes a rounded nose of the rings
// behind it. `paint` gives the color of each band between two rings, by
// how much that side of it looks up: 1 on top, 0 on the sides, -1 below.
// Only the sides that the camera sees are drawn, each as light as the way
// it faces. `caps` are the colors of the two ends, where they are open.
export function orientedTube(
  ctx: Ctx,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
  rings: readonly Ring[],
  paint: (band: number, up: number) => string,
  sides = 8,
  caps: readonly [front: string | null, back: string | null] = [null, null]
) {
  const turns = turnsOf(sides);
  const point = (ring: Ring, side: number) => {
    const across = turns[side * 2] * ring[2];
    return tilted(
      cx + dx * ring[0] - dy * across,
      cy + dy * ring[0] + dx * across,
      ring[1] + turns[side * 2 + 1] * ring[3]
    );
  };
  if (casting) {
    cast(
      0,
      0,
      rings.flatMap((ring) =>
        Array.from({ length: sides }, (_, side) => point(ring, side))
      ),
      true
    );
    return;
  }

  // Where every corner is on the screen
  const spots: Spot[][] = rings.map((ring) => {
    const row: Spot[] = [];
    for (let side = 0; side < sides; side++) {
      const [x, y, z] = point(ring, side);
      row.push([(x - y) * HALF_W, (x + y) * HALF_H - z]);
    }
    return row;
  });
  // Sides of one color are filled in one go
  const fills = new Map<string, Spot[][]>();
  const fill = (corners: Spot[], color: string) => {
    const shapes = fills.get(color);
    if (shapes) {
      shapes.push(corners);
    } else {
      fills.set(color, [corners]);
    }
  };

  // Along the tube, across it and up, with a tile as long as it is on the
  // ground: what the camera looks along, from where x and y are highest
  const ahead = (dx + dy) * TILE_RISE;
  const beside = (dx - dy) * TILE_RISE;
  for (let band = 0; band < rings.length - 1; band++) {
    const front = rings[band];
    const back = rings[band + 1];
    const run = (back[0] - front[0]) * TILE_RISE;
    for (let side = 0; side < sides; side++) {
      const next = (side + 1) % sides;
      // Which way this side faces: across its two diagonals, from the
      // front of the one corner to the back of the other
      const py =
        (turns[next * 2] * back[2] - turns[side * 2] * front[2]) * TILE_RISE;
      const pz =
        back[1] -
        front[1] +
        turns[next * 2 + 1] * back[3] -
        turns[side * 2 + 1] * front[3];
      const qy =
        (turns[side * 2] * back[2] - turns[next * 2] * front[2]) * TILE_RISE;
      const qz =
        back[1] -
        front[1] +
        turns[side * 2 + 1] * back[3] -
        turns[next * 2 + 1] * front[3];
      let nx = py * qz - pz * qy;
      let ny = run * (pz - qz);
      let nz = run * (qy - py);
      const length = Math.hypot(nx, ny, nz);
      if (length === 0) {
        continue;
      }
      // Away from the middle of the tube
      const middle = ((side + 0.5) / sides) * Math.PI * 2;
      const up = Math.sin(middle);
      const out =
        ny * Math.cos(middle) * (front[2] + back[2]) * TILE_RISE +
        nz * up * (front[3] + back[3]);
      const sign = (out < 0 ? -1 : 1) / length;
      nx *= sign;
      ny *= sign;
      nz *= sign;
      if (nx * ahead + ny * beside + nz * TILE_H <= 0) {
        continue;
      }
      const wx = dx * nx - dy * ny;
      const wy = dy * nx + dx * ny;
      const flat = Math.hypot(wx, wy);
      const wall = flat > 0.001 ? 0.75 + (0.09 * (wy - wx)) / flat : 0.75;
      fill(
        [
          spots[band][side],
          spots[band][next],
          spots[band + 1][next],
          spots[band + 1][side],
        ],
        // In a few steps of light, so that there are fewer colors to fill
        shade(
          paint(band, up),
          Math.round(
            (nz > 0 ? wall + (1 - wall) * nz : wall * (1 + 0.3 * nz)) * LIGHTS
          ) / LIGHTS
        )
      );
    }
  }
  const [front, back] = caps;
  if (front !== null && dx + dy > 0.001) {
    fill(spots[0], shade(front, 0.75 + 0.09 * (dy - dx)));
  }
  if (back !== null && dx + dy < -0.001) {
    fill(spots[spots.length - 1], shade(back, 0.75 + 0.09 * (dx - dy)));
  }

  const trace = (corners: readonly Spot[]) => {
    ctx.moveTo(corners[0][0], corners[0][1]);
    for (let index = 1; index < corners.length; index++) {
      ctx.lineTo(corners[index][0], corners[index][1]);
    }
    ctx.closePath();
  };
  // The whole of it first, so that nothing shows between its sides
  const edge = around(spots.flat());
  ctx.beginPath();
  trace(edge);
  ctx.fillStyle = ink(shade(paint((rings.length - 1) >> 1, 0), 0.8));
  ctx.fill();
  for (const [color, shapes] of fills) {
    ctx.beginPath();
    shapes.forEach(trace);
    ctx.fillStyle = ink(color);
    ctx.fill();
  }
  if (currentTheme().outline) {
    ctx.beginPath();
    trace(edge);
    outline(ctx);
  }
}

// How high a ring of a turned solid is, in pixels, and how far out, in tiles
export type Level = readonly [z: number, radius: number];

// A solid that is round about an upright axis, like the crown of a tree: it
// goes from one ring to the next, from the bottom up, with flat sides. The
// axis stands at (x, y) on the screen. `paint` gives the color of each band
// between two rings, and `top` that of the last ring, where it is open.
// Only the sides that the camera sees are drawn, each as light as the way
// it faces, like the walls and the roof of a building.
export function turned(
  ctx: Ctx,
  x: number,
  y: number,
  levels: readonly Level[],
  paint: (band: number) => string,
  sides = 6,
  top: string | null = null,
  twist = 0
) {
  const angle = (side: number) => twist + (side / sides) * Math.PI * 2;
  if (casting) {
    cast(
      x,
      y,
      levels.flatMap(([z, radius]) =>
        Array.from(
          { length: sides },
          (_, side): Point3 => [
            radius * Math.cos(angle(side)),
            radius * Math.sin(angle(side)),
            z,
          ]
        )
      ),
      true
    );
    return;
  }
  const spots: Spot[][] = levels.map(([z, radius]) =>
    Array.from({ length: sides }, (_, side): Spot => {
      const gx = radius * Math.cos(angle(side));
      const gy = radius * Math.sin(angle(side));
      return [x + (gx - gy) * HALF_W, y + (gx + gy) * HALF_H - z];
    })
  );
  const fills: [string, Spot[]][] = [];
  for (let band = 0; band < levels.length - 1; band++) {
    const [z0, r0] = levels[band];
    const [z1, r1] = levels[band + 1];
    // How much a side of this band leans out, and how much it looks up
    const rise = z1 - z0;
    const lean = (r0 - r1) * TILE_RISE;
    const length = Math.hypot(rise, lean);
    if (length === 0) {
      continue;
    }
    const out = rise / length;
    const up = lean / length;
    for (let side = 0; side < sides; side++) {
      const middle = angle(side + 0.5);
      const [nx, ny] = [Math.cos(middle) * out, Math.sin(middle) * out];
      if ((nx + ny) * TILE_RISE + up * TILE_H <= 0) {
        continue;
      }
      const wall =
        out > 0.001
          ? 0.75 + 0.09 * (Math.sin(middle) - Math.cos(middle))
          : 0.75;
      const next = (side + 1) % sides;
      fills.push([
        shade(
          paint(band),
          Math.round(
            (up > 0 ? wall + (1 - wall) * up : wall * (1 + 0.3 * up)) * LIGHTS
          ) / LIGHTS
        ),
        [
          spots[band][side],
          spots[band][next],
          spots[band + 1][next],
          spots[band + 1][side],
        ],
      ]);
    }
  }
  if (top !== null) {
    fills.push([top, spots[spots.length - 1]]);
  }
  const trace = (corners: readonly Spot[]) => {
    ctx.moveTo(corners[0][0], corners[0][1]);
    for (let index = 1; index < corners.length; index++) {
      ctx.lineTo(corners[index][0], corners[index][1]);
    }
    ctx.closePath();
  };
  // The whole of it first, so that nothing shows between its sides
  const edge = around(spots.flat());
  ctx.beginPath();
  trace(edge);
  ctx.fillStyle = ink(shade(paint((levels.length - 1) >> 1), 0.8));
  ctx.fill();
  for (const [color, corners] of fills) {
    ctx.beginPath();
    trace(corners);
    ctx.fillStyle = ink(color);
    ctx.fill();
  }
  if (currentTheme().outline) {
    ctx.beginPath();
    trace(edge);
    outline(ctx);
  }
}

// What the sun adds to the color of leaves, and what the shade does: leaves
// in the sun are yellower, not only paler, and leaves in the shade are bluer
const SUNLIT = [255, 242, 160];
const SHADED = [18, 44, 78];

// The color of something leafy where it is this light: 1 is its own color
function leafy(color: string, light: number) {
  const value = parseInt(color.slice(1), 16);
  const [toward, amount] =
    light > 1 ? [SUNLIT, (light - 1) * 1.5] : [SHADED, 1 - light];
  const channels = [(value >> 16) & 255, (value >> 8) & 255, value & 255].map(
    (channel, index) =>
      Math.round(channel + (toward[index] - channel) * Math.min(1, amount))
  );
  return `#${channels
    .map((channel) => channel.toString(16).padStart(2, "0"))
    .join("")}`;
}

// How light a ball is from where the sun is on it to the far side
const BALL_LIGHT: readonly (readonly [at: number, light: number])[] = [
  [0, 1.24],
  [0.2, 1.14],
  [0.4, 1.02],
  [0.58, 0.86],
  [0.78, 0.72],
  [1, 0.62],
];

// A smooth ball, like the crown of a tree, or one that is taller or flatter
// than it is wide. Its middle is `z` pixels above (x, y) on the screen, and
// it looks `wide` pixels from its middle to its side and `tall` pixels from
// its middle to its top. It is light where the sun is, up and to the left,
// and gets darker around to the other side. With `cap`, the part of it
// above `from`, between -1 at its bottom and 1 at its top, is that color.
export function ball(
  ctx: Ctx,
  x: number,
  y: number,
  z: number,
  wide: number,
  tall: number,
  color: string,
  cap: string | null = null,
  from = 0.3
) {
  // Seen from above at the map's angle, a ball that is `wide` across looks
  // at least half as tall: the rest is how high it really is
  const high = Math.sqrt(Math.max(0, tall * tall - (wide * wide) / 4));
  if (casting) {
    const rings: Point3[] = [];
    const radius = wide / (HALF_W * Math.SQRT2);
    for (let ring = -3; ring <= 3; ring++) {
      const up = Math.sin((ring * Math.PI) / 6);
      const far = radius * Math.cos((ring * Math.PI) / 6);
      for (let step = 0; step < 12; step++) {
        const angle = (step * Math.PI) / 6;
        rings.push([
          far * Math.cos(angle),
          far * Math.sin(angle),
          z + high * up,
        ]);
      }
    }
    cast(x, y, rings, true);
    return;
  }
  const middle = y - z;
  const light = (paint: string, sunny = true) => {
    // Drawn as a circle that is squeezed to the shape of the ball. The sun
    // is on it up and to the left, and the far side is that far away.
    const glow = ctx.createRadialGradient(
      -0.36 * wide,
      -0.44 * wide,
      0,
      -0.36 * wide,
      -0.44 * wide,
      1.58 * wide
    );
    for (const [at, amount] of BALL_LIGHT) {
      glow.addColorStop(
        at,
        ink(leafy(paint, sunny ? amount : Math.min(1, amount)))
      );
    }
    return glow;
  };
  ctx.save();
  ctx.translate(x, middle);
  ctx.scale(1, tall / wide);
  ctx.beginPath();
  ctx.arc(0, 0, wide, 0, Math.PI * 2);
  ctx.fillStyle = light(color);
  ctx.fill();
  if (cap !== null) {
    // Everything above the ring around it at that height
    const ring = wide * Math.sqrt(1 - from * from);
    const at = ((-high * from) / tall) * wide;
    ctx.save();
    ctx.clip();
    ctx.beginPath();
    ctx.rect(-wide, -wide, wide * 2, wide + at);
    ctx.ellipse(0, at, ring, ((ring / 2) * wide) / tall, 0, 0, Math.PI);
    // Snow, which the sun doesn't turn yellow
    ctx.fillStyle = light(cap, false);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
  if (currentTheme().outline) {
    ctx.beginPath();
    ctx.ellipse(x, middle, wide, tall, 0, 0, Math.PI * 2);
    outline(ctx);
  }
}

// How many steps of light there are on a tube between dark and its color
const LIGHTS = 20;

// How far across and how far up each corner of a ring with that many sides
// is, one after the other
const turnTables = new Map<number, number[]>();
function turnsOf(sides: number) {
  let turns = turnTables.get(sides);
  if (!turns) {
    turns = [];
    for (let side = 0; side < sides; side++) {
      const angle = (side / sides) * Math.PI * 2;
      turns.push(Math.cos(angle), Math.sin(angle));
    }
    turnTables.set(sides, turns);
  }
  return turns;
}

// The shadow of what holds something up whose bottom is drawn `height`
// above the ground, like the wheels of a vehicle, which aren't drawn.
// Without it the shadow starts a little away from what casts it, which
// then seems to float.
export function castUnder(
  cx: number,
  cy: number,
  dx: number,
  dy: number,
  length: number,
  width: number,
  height: number
) {
  if (casting) {
    const top = Math.max(height, SHADOW_MIN);
    orientedBox(casting, cx, cy, dx, dy, length, width, 0, top, SHADOW);
  }
}

export function tileDiamond(ctx: Ctx, x: number, y: number, inset = 0) {
  const px = worldX(x, y);
  const py = worldY(x, y);
  ctx.beginPath();
  ctx.moveTo(px, py + inset);
  ctx.lineTo(px + HALF_W - inset * 2, py + HALF_H);
  ctx.lineTo(px, py + TILE_H - inset);
  ctx.lineTo(px - HALF_W + inset * 2, py + HALF_H);
  ctx.closePath();
}
