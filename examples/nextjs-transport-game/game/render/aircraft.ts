import type { Ctx } from "./shapes";
import {
  GLASS,
  box,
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
    const nx = x + dx * (len / 2 + 0.01);
    const ny = y + dy * (len / 2 + 0.01);
    const wx = worldX(nx, ny);
    const wy = worldY(nx, ny) - (z + 5);
    if (Math.floor(seconds * 10) % 2 === 0) {
      ctx.beginPath();
      ctx.arc(wx, wy, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = ink("rgba(180, 190, 200, 0.45)");
      ctx.fill();
    } else {
      ctx.strokeStyle = ink("#9aa5b0");
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(wx - 4, wy);
      ctx.lineTo(wx + 4, wy);
      ctx.stroke();
    }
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

function spinProp(
  ctx: Ctx,
  nx: number,
  ny: number,
  z: number,
  seconds: number
) {
  const wx = worldX(nx, ny);
  const wy = worldY(nx, ny) - z;
  if (Math.floor(seconds * 10) % 2 === 0) {
    ctx.beginPath();
    ctx.arc(wx, wy, 3.5, 0, Math.PI * 2);
    ctx.fillStyle = ink("rgba(180, 190, 200, 0.45)");
    ctx.fill();
  } else {
    ctx.strokeStyle = ink("#9aa5b0");
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(wx - 4, wy);
    ctx.lineTo(wx + 4, wy);
    ctx.stroke();
  }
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
        const px = ex + dx * 0.04;
        const py = ey + dy * 0.04;
        spinProp(ctx, px, py, z + 2.5, seconds);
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

// A plane over a point of the map, `height` pixels up, with its shadow on
// the ground under it. `seconds` turns the propeller.
export function drawPlane(
  ctx: Ctx,
  x: number,
  y: number,
  dx: number,
  dy: number,
  height: number,
  color: string,
  model: string,
  seconds: number
): void {
  const len = PLANE_LENGTHS[model] ?? PLANE_LENGTHS.puffin;

  // The shadow gets smaller and fainter as the plane climbs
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

  // On the ground it stands on its wheels
  const z = height === 0 ? 2 : height;
  const toward = dx + dy > 0;

  if (model === "comet") {
    drawComet(ctx, x, y, dx, dy, z, color, toward);
  } else if (model === "condor") {
    drawCondor(ctx, x, y, dx, dy, z, color, seconds, toward);
  } else if (model === "albatross") {
    drawAlbatross(ctx, x, y, dx, dy, z, color, toward);
  } else {
    drawPuffin(ctx, x, y, dx, dy, z, color, seconds, toward);
  }
}

function runwayGround(ctx: Ctx, x: number, y: number, column: number) {
  quad(
    ctx,
    0,
    0,
    [
      [x, y, 0],
      [x + 1, y, 0],
      [x + 1, y + 1, 0],
      [x, y + 1, 0],
    ],
    TARMAC
  );

  for (let t = 0.22; t <= 0.78; t += 0.14) {
    quad(
      ctx,
      0,
      0,
      [
        [x + t, y + 0.48, 0.02],
        [x + t + 0.07, y + 0.48, 0.02],
        [x + t + 0.07, y + 0.52, 0.02],
        [x + t, y + 0.52, 0.02],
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
          [from, y + s, 0.02],
          [to, y + s, 0.02],
          [to, y + s + 0.06, 0.02],
          [from, y + s + 0.06, 0.02],
        ],
        RUNWAY_MARK
      );
    }
  };

  if (column === 0) {
    stripe(x + 0.02, x + 0.08);
  }
  if (column === 3) {
    stripe(x + 0.92, x + 0.98);
  }

  quad(
    ctx,
    0,
    0,
    [
      [x + 0.01, y + 0.02, 0.02],
      [x + 0.99, y + 0.02, 0.02],
      [x + 0.99, y + 0.05, 0.02],
      [x + 0.01, y + 0.05, 0.02],
    ],
    RUNWAY_MARK
  );
  quad(
    ctx,
    0,
    0,
    [
      [x + 0.01, y + 0.95, 0.02],
      [x + 0.99, y + 0.95, 0.02],
      [x + 0.99, y + 0.98, 0.02],
      [x + 0.01, y + 0.98, 0.02],
    ],
    RUNWAY_MARK
  );
}

function apronGround(ctx: Ctx, x: number, y: number, taxi: boolean) {
  quad(
    ctx,
    0,
    0,
    [
      [x, y, 0],
      [x + 1, y, 0],
      [x + 1, y + 1, 0],
      [x, y + 1, 0],
    ],
    APRON
  );
  if (taxi) {
    quad(
      ctx,
      0,
      0,
      [
        [x + 0.47, y + 0.5, 0.02],
        [x + 0.53, y + 0.5, 0.02],
        [x + 0.53, y + 1, 0.02],
        [x + 0.47, y + 1, 0.02],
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
  color: string
) {
  const walls = "#ebe6dc";
  const roof = shade(color, 0.82);
  const x0 = column === 0 ? x + 0.02 : x;
  const x1 = column === 0 ? x + 1 : x + 0.98;
  const y0 = y + 0.06;
  const y1 = y + 0.34;
  box(ctx, 0, 0, x0, y0, x1, y1, 0, 10, walls, roof);
  windowBand(ctx, 0, 0, "left", x0 + 0.06, x1 - 0.06, y1, 2, 8, GLASS);
}

function towerStanding(ctx: Ctx, x: number, y: number, color: string) {
  const cx = x + 0.5;
  const cy = y + 0.42;
  box(ctx, 0, 0, cx - 0.06, cy - 0.06, cx + 0.06, cy + 0.06, 0, 22, "#e2ddd4");
  box(
    ctx,
    0,
    0,
    cx - 0.14,
    cy - 0.1,
    cx + 0.14,
    cy + 0.1,
    22,
    28,
    "#d8dde3",
    GLASS
  );
  box(ctx, 0, 0, cx - 0.16, cy - 0.11, cx + 0.16, cy + 0.11, 28, 31, color);
}

// One tile of an airport, by where in the airport it is. Its back row has
// the terminal over two tiles, the tower, and the ground in front of the
// hangar. Its front row is the runway. What lies flat (`ground`) and what
// stands on it are drawn apart, so that planes can go between the two.
export function drawAirportTile(
  ctx: Ctx,
  x: number,
  y: number,
  column: number,
  row: number,
  color: string,
  ground: boolean
): void {
  if (row === 1) {
    if (ground) {
      runwayGround(ctx, x, y, column);
    }
    return;
  }

  if (ground) {
    apronGround(ctx, x, y, column === 3);
    return;
  }

  if (column === 0 || column === 1) {
    terminalStanding(ctx, x, y, column, color);
  } else if (column === 2) {
    towerStanding(ctx, x, y, color);
  }
}

// The hangar of an airport, with its doors toward the runway
export function drawHangar(
  ctx: Ctx,
  x: number,
  y: number,
  color: string
): void {
  const walls = "#cfd5dc";
  const x0 = x + 0.06;
  const x1 = x + 0.94;
  const y0 = y + 0.04;
  const y1 = y + 0.72;
  box(ctx, 0, 0, x0, y0, x1, y1, 0, 14, walls);
  gableRoof(
    ctx,
    0,
    0,
    x0 - 0.02,
    y0 - 0.02,
    x1 + 0.02,
    y1 + 0.02,
    14,
    5,
    color,
    walls,
    true
  );
  windowBand(ctx, 0, 0, "left", x + 0.28, x + 0.72, y1, 0, 12, "#252930");
}
