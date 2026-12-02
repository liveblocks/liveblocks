import type { Ctx, Point3 } from "./shapes";
import {
  GLASS,
  TILE_RISE,
  box,
  castUnder,
  gableRoof,
  orientedBox,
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
const TARMAC = "#3c4249";
const APRON = "#d8d4cc";
const RUNWAY_MARK = "#f5f5f0";
const TAXI = "#e8c84a";

function planePart(
  ctx: Ctx,
  x: number,
  y: number,
  dx: number,
  dy: number,
  along: number,
  length: number,
  width: number,
  z0: number,
  z1: number,
  side: string,
  top = side
) {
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
}

function drawPuffin(
  ctx: Ctx,
  x: number,
  y: number,
  dx: number,
  dy: number,
  z: number,
  color: string,
  seconds: number,
  spin: number,
  toward: boolean
) {
  const len = PLANE_LENGTHS.puffin;
  const span = 0.55;
  const wingW = 0.07;
  const roof = shade(color, 0.9);

  const wings = () => {
    orientedBox(ctx, x, y, -dy, dx, span, wingW, z + 1.5, z + 2.5, "#d0d5db");
  };
  const fuselage = () => {
    planePart(ctx, x, y, dx, dy, 0, len, 0.11, z, z + 5, BODY, color);
    planePart(
      ctx,
      x,
      y,
      dx,
      dy,
      0,
      len - 0.04,
      0.1,
      z + 5,
      z + 6.5,
      BODY,
      roof
    );
  };
  const tail = () => {
    planePart(
      ctx,
      x,
      y,
      dx,
      dy,
      -len / 2 + 0.06,
      0.14,
      0.05,
      z + 4,
      z + 5.5,
      BODY
    );
    orientedBox(
      ctx,
      x - dx * (len / 2 - 0.05),
      y - dy * (len / 2 - 0.05),
      -dy,
      dx,
      0.18,
      0.04,
      z + 4,
      z + 5.5,
      BODY
    );
    planePart(
      ctx,
      x,
      y,
      dx,
      dy,
      -len / 2 + 0.04,
      0.05,
      0.09,
      z + 5.5,
      z + 9,
      color
    );
  };
  const nose = () => {
    planePart(
      ctx,
      x,
      y,
      dx,
      dy,
      len / 2 - 0.06,
      0.08,
      0.08,
      z + 5,
      z + 6.2,
      DARK,
      GLASS
    );
    drawPropeller(
      ctx,
      x + dx * (len / 2 + 0.012),
      y + dy * (len / 2 + 0.012),
      z + 3,
      dx,
      dy,
      4.6,
      seconds,
      spin
    );
  };

  const parts = toward
    ? [wings, tail, fuselage, nose]
    : [wings, nose, fuselage, tail];
  for (const draw of parts) {
    draw();
  }
}

function sweptWing(
  ctx: Ctx,
  x: number,
  y: number,
  dx: number,
  dy: number,
  sign: number,
  root: number,
  tip: number,
  z: number,
  color: string
) {
  const px = -dy * sign;
  const py = dx * sign;
  const rootA = root / 2;
  const tipA = tip / 2;
  const sweep = 0.06;
  quad(
    ctx,
    0,
    0,
    [
      [x + dx * rootA + px * 0.02, y + dy * rootA + py * 0.02, z + 2],
      [x + dx * rootA + px * root, y + dy * rootA + py * root, z + 2],
      [
        x + dx * (rootA - sweep) + px * tip,
        y + dy * (rootA - sweep) + py * tip,
        z + 1.5,
      ],
      [
        x + dx * (rootA - sweep) + px * 0.02,
        y + dy * (rootA - sweep) + py * 0.02,
        z + 1.5,
      ],
    ],
    color
  );
}

function drawComet(
  ctx: Ctx,
  x: number,
  y: number,
  dx: number,
  dy: number,
  z: number,
  color: string,
  toward: boolean
) {
  const len = PLANE_LENGTHS.comet;
  const roof = shade(color, 0.88);
  const wingColor = "#c8cdd4";

  const wings = () => {
    sweptWing(ctx, x, y, dx, dy, 1, len * 0.35, 0.38, z, wingColor);
    sweptWing(ctx, x, y, dx, dy, -1, len * 0.35, 0.38, z, wingColor);
    const engZ = z + 1;
    for (const side of [-1, 1] as const) {
      const ex = x + -dy * side * 0.22;
      const ey = y + dx * side * 0.22;
      orientedBox(
        ctx,
        ex,
        ey,
        dx,
        dy,
        0.1,
        0.06,
        engZ,
        engZ + 3.5,
        "#5a6068",
        "#707780"
      );
    }
  };
  const fuselage = () => {
    planePart(ctx, x, y, dx, dy, 0, len, 0.12, z, z + 5, BODY, color);
    planePart(
      ctx,
      x,
      y,
      dx,
      dy,
      0.02,
      len - 0.08,
      0.11,
      z + 5,
      z + 7,
      BODY,
      roof
    );
  };
  const tail = () => {
    orientedBox(
      ctx,
      x - dx * (len / 2 - 0.08),
      y - dy * (len / 2 - 0.08),
      -dy,
      dx,
      0.22,
      0.05,
      z + 5,
      z + 6.5,
      BODY
    );
    planePart(
      ctx,
      x,
      y,
      dx,
      dy,
      -len / 2 + 0.05,
      0.06,
      0.1,
      z + 6.5,
      z + 11,
      color
    );
  };
  const nose = () => {
    planePart(
      ctx,
      x,
      y,
      dx,
      dy,
      len / 2 - 0.1,
      0.12,
      0.1,
      z + 5,
      z + 7,
      DARK,
      GLASS
    );
  };

  const parts = toward
    ? [wings, tail, fuselage, nose]
    : [wings, nose, fuselage, tail];
  for (const draw of parts) {
    draw();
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

function drawCondor(
  ctx: Ctx,
  x: number,
  y: number,
  dx: number,
  dy: number,
  z: number,
  color: string,
  seconds: number,
  spin: number,
  toward: boolean
) {
  const len = PLANE_LENGTHS.condor;
  const span = 0.55 * 1.35;
  const wingW = 0.07;
  const roof = shade(color, 0.9);
  const stripeAt = -0.02;

  const wings = () => {
    orientedBox(ctx, x, y, -dy, dx, span, wingW, z + 1.5, z + 2.5, "#d0d5db");
    const nacelleOffsets = [0.14, 0.3] as const;
    for (const side of [-1, 1] as const) {
      for (const off of nacelleOffsets) {
        const ex = x + -dy * side * off;
        const ey = y + dx * side * off;
        orientedBox(
          ctx,
          ex,
          ey,
          dx,
          dy,
          0.08,
          0.05,
          z + 1.2,
          z + 2.8,
          "#5a6068",
          "#707880"
        );
        const px = ex + dx * 0.05;
        const py = ey + dy * 0.05;
        drawPropeller(ctx, px, py, z + 2, dx, dy, 3.1, seconds, spin);
      }
    }
  };
  const fuselage = () => {
    planePart(ctx, x, y, dx, dy, 0, len, 0.11, z, z + 5, BODY, color);
    planePart(
      ctx,
      x,
      y,
      dx,
      dy,
      stripeAt,
      len - 0.06,
      0.1,
      z + 5,
      z + 6.5,
      BODY,
      roof
    );
  };
  const tail = () => {
    planePart(
      ctx,
      x,
      y,
      dx,
      dy,
      -len / 2 + 0.06,
      0.14,
      0.05,
      z + 4,
      z + 5.5,
      BODY
    );
    orientedBox(
      ctx,
      x - dx * (len / 2 - 0.05),
      y - dy * (len / 2 - 0.05),
      -dy,
      dx,
      0.2,
      0.04,
      z + 4,
      z + 5.5,
      BODY
    );
    planePart(
      ctx,
      x,
      y,
      dx,
      dy,
      -len / 2 + 0.04,
      0.05,
      0.09,
      z + 5.5,
      z + 9.5,
      color
    );
  };
  const nose = () => {
    planePart(
      ctx,
      x,
      y,
      dx,
      dy,
      len / 2 - 0.06,
      0.08,
      0.08,
      z + 5,
      z + 6.2,
      DARK,
      GLASS
    );
  };

  const parts = toward
    ? [wings, tail, fuselage, nose]
    : [wings, nose, fuselage, tail];
  for (const draw of parts) {
    draw();
  }
}

function drawAlbatross(
  ctx: Ctx,
  x: number,
  y: number,
  dx: number,
  dy: number,
  z: number,
  color: string,
  toward: boolean
) {
  const len = PLANE_LENGTHS.albatross;
  const roof = shade(color, 0.88);
  const wingColor = "#c8cdd4";
  const bodyW = 0.12 * 1.3;
  const root = len * 0.35 * 1.3;
  const tip = 0.38 * 1.3;

  const wings = () => {
    sweptWing(ctx, x, y, dx, dy, 1, root, tip, z, wingColor);
    sweptWing(ctx, x, y, dx, dy, -1, root, tip, z, wingColor);
    const engAlong = [0.06, -0.1] as const;
    for (const side of [-1, 1] as const) {
      for (const along of engAlong) {
        const ex = x + dx * along + -dy * side * 0.28;
        const ey = y + dy * along + dx * side * 0.28;
        orientedBox(
          ctx,
          ex,
          ey,
          dx,
          dy,
          0.11,
          0.065,
          z + 1,
          z + 3.8,
          "#5a6068",
          "#707780"
        );
      }
    }
  };
  const fuselage = () => {
    planePart(ctx, x, y, dx, dy, 0, len, bodyW, z, z + 5, BODY, color);
    planePart(
      ctx,
      x,
      y,
      dx,
      dy,
      0.02,
      len - 0.08,
      bodyW - 0.01,
      z + 5,
      z + 7.5,
      BODY,
      roof
    );
    planePart(
      ctx,
      x,
      y,
      dx,
      dy,
      0.1,
      0.12,
      bodyW + 0.02,
      z + 5.5,
      z + 8.5,
      BODY,
      "#e4e8ed"
    );
  };
  const tail = () => {
    orientedBox(
      ctx,
      x - dx * (len / 2 - 0.08),
      y - dy * (len / 2 - 0.08),
      -dy,
      dx,
      0.24,
      0.055,
      z + 5,
      z + 6.5,
      BODY
    );
    planePart(
      ctx,
      x,
      y,
      dx,
      dy,
      -len / 2 + 0.05,
      0.06,
      bodyW - 0.02,
      z + 6.5,
      z + 11.5,
      color
    );
  };
  const nose = () => {
    planePart(
      ctx,
      x,
      y,
      dx,
      dy,
      len / 2 - 0.1,
      0.12,
      bodyW - 0.02,
      z + 5,
      z + 7,
      DARK,
      GLASS
    );
  };

  const parts = toward
    ? [wings, tail, fuselage, nose]
    : [wings, nose, fuselage, tail];
  for (const draw of parts) {
    draw();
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
  const toward = dx + dy > 0;
  if (height === 0) {
    const length = PLANE_LENGTHS[model] ?? PLANE_LENGTHS.puffin;
    castUnder(x, y, dx, dy, length * 0.8, 0.1, WHEELS);
  }

  if (model === "comet") {
    drawComet(ctx, x, y, dx, dy, z, color, toward);
  } else if (model === "condor") {
    drawCondor(ctx, x, y, dx, dy, z, color, seconds, spin, toward);
  } else if (model === "albatross") {
    drawAlbatross(ctx, x, y, dx, dy, z, color, toward);
  } else {
    drawPuffin(ctx, x, y, dx, dy, z, color, seconds, spin, toward);
  }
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

  for (let t = 0.22; t <= 0.78; t += 0.14) {
    quad(
      ctx,
      0,
      0,
      [
        at(t, 0.48, 0.02),
        at(t + 0.07, 0.48, 0.02),
        at(t + 0.07, 0.52, 0.02),
        at(t, 0.52, 0.02),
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

  quad(
    ctx,
    0,
    0,
    [
      at(0.01, 0.02, 0.02),
      at(0.99, 0.02, 0.02),
      at(0.99, 0.05, 0.02),
      at(0.01, 0.05, 0.02),
    ],
    RUNWAY_MARK
  );
  quad(
    ctx,
    0,
    0,
    [
      at(0.01, 0.95, 0.02),
      at(0.99, 0.95, 0.02),
      at(0.99, 0.98, 0.02),
      at(0.01, 0.98, 0.02),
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
