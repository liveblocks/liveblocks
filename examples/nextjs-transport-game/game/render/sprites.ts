import { TILE_H, TILE_W } from "../constants";
import { createRng, type Rng } from "../rng";
import type { Climate } from "../climate";
import type { IndustryType } from "../world";
import { grainPicture } from "./effects";
import {
  ball,
  box,
  cast,
  castShadows,
  type Ctx,
  cylinder,
  findGround,
  gableRoof,
  GLASS,
  HALF_H,
  HALF_W,
  hipRoof,
  type Point3,
  quad,
  shade,
  SHADOW_ALPHA,
  SHADOW_SOFT,
  SHADOW_X,
  SHADOW_Y,
  soften,
  strut,
  TILE_RISE,
  turned,
  upright,
  windowBand,
} from "./shapes";
import { type Look, LOOKS, type TreeKind, type TreeSpec } from "./looks";
import { currentTheme, ink, outline, type Theme } from "./theme";

// Everything that never changes (trees, houses, industries) is drawn once
// into a small off-screen canvas, then stamped onto the map every frame.
export type Sprite = {
  canvas: HTMLCanvasElement;
  // How many canvas pixels the picture has per world pixel, and the theme
  // it was drawn in
  scale: number;
  theme: Theme | null;
  // Size in world pixels, and where the tile-space origin is inside of it
  width: number;
  height: number;
  ax: number;
  ay: number;
  // How far above the ground at the back corner of its tiles the picture
  // reaches: how tall what stands there is, if it stands at the back
  top: number;
  draw: (ctx: Ctx, ox: number, oy: number) => void;
  // The shadow that it casts on the ground, once that was asked for
  shadow: HTMLCanvasElement | null;
  // Makes the canvases that it is drawn on
  createCanvas: CanvasFactory;
};

export type CanvasFactory = (
  width: number,
  height: number
) => HTMLCanvasElement;

export type Sprites = {
  // [tree count - 1][variant]
  trees: Sprite[][];
  // [house variant][look]: every kind of building comes in several shapes
  // and colors
  houses: Sprite[][];
  industries: Record<IndustryType, Sprite>;
};

// A sprite that has fewer pixels than the screen shows looks blurry, so
// sprites are drawn again with more pixels when the map is zoomed in.
const MIN_SPRITE_SCALE = 2;
const MAX_SPRITE_SCALE = 6;
const PADDING = 3;

// How many pixels per world pixel a sprite needs to look sharp, when one
// world pixel covers this many screen pixels
export function spriteScale(screenPixels: number) {
  return Math.max(
    // Big pixels need fewer of them
    currentTheme().pixel > 1 ? 1 : MIN_SPRITE_SCALE,
    Math.min(MAX_SPRITE_SCALE, Math.ceil(screenPixels - 0.01))
  );
}

function paint(sprite: Sprite, scale: number) {
  const { canvas } = sprite;
  // Resizing a canvas also clears it
  canvas.width = Math.ceil(sprite.width * scale);
  canvas.height = Math.ceil(sprite.height * scale);
  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  sprite.draw(ctx, sprite.ax, sprite.ay);
  sprite.scale = scale;
  sprite.theme = currentTheme();
  if (sprite.theme.sunlight) {
    shadeGround(sprite, ctx);
  }
}

// Canvases to work on, that every sprite uses in turn
let scratch: {
  yard: HTMLCanvasElement;
  shadow: HTMLCanvasElement;
  spread: HTMLCanvasElement;
  unseen: HTMLCanvasElement;
} | null = null;

// Where the sun shines, a sprite with ground of its own has its shadow on
// that ground as a part of its picture, and the grain of the map's ground:
// what the map has of them is under the sprite
function shadeGround(sprite: Sprite, ctx: Ctx) {
  const { canvas, scale, ax, ay, createCanvas } = sprite;
  scratch ??= {
    yard: createCanvas(1, 1),
    shadow: createCanvas(1, 1),
    spread: createCanvas(1, 1),
    unseen: createCanvas(1, 1),
  };
  const yard = scratch.yard.getContext("2d");
  const shadow = scratch.shadow.getContext("2d");
  const spread = scratch.spread.getContext("2d");
  const unseen = scratch.unseen.getContext("2d");
  if (!yard || !shadow || !spread || !unseen) {
    return;
  }
  // Resizing a canvas also clears it
  scratch.yard.width = canvas.width;
  scratch.yard.height = canvas.height;
  yard.setTransform(scale, 0, 0, scale, 0, 0);
  if (!findGround(yard, () => sprite.draw(yard, ax, ay))) {
    return;
  }
  scratch.shadow.width = canvas.width;
  scratch.shadow.height = canvas.height;
  shadow.setTransform(scale, 0, 0, scale, 0, 0);
  castShadows(shadow, () => sprite.draw(unseen, ax, ay));
  // Its edges are as soft as those of the shadows on the map. A sprite has
  // many pixels to a world pixel, so they are spread out in two goes, each
  // by less: that comes to as much, and is smoother.
  scratch.spread.width = canvas.width;
  scratch.spread.height = canvas.height;
  const radius = SHADOW_SOFT * scale * Math.SQRT1_2;
  soften(spread, scratch.shadow, radius);
  soften(shadow, scratch.spread, radius);
  shadow.setTransform(1, 0, 0, 1, 0, 0);
  shadow.globalCompositeOperation = "destination-in";
  shadow.drawImage(scratch.yard, 0, 0);
  // The ground itself isn't needed after this: grain takes its place
  const grain = yard.createPattern(grainPicture(createCanvas), "repeat");
  yard.globalCompositeOperation = "source-in";
  yard.fillStyle = grain ?? "transparent";
  yard.fillRect(0, 0, sprite.width, sprite.height);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(scratch.yard, 0, 0);
  ctx.globalAlpha = SHADOW_ALPHA;
  ctx.drawImage(scratch.shadow, 0, 0);
  ctx.restore();
}

// The sprite's picture, with this many pixels per world pixel. Each sprite
// only keeps one version, so memory use doesn't grow while zooming.
export function spriteImage(sprite: Sprite, scale: number) {
  if (sprite.scale !== scale || sprite.theme !== currentTheme()) {
    paint(sprite, scale);
  }
  return sprite.canvas;
}

// How far the shadow of a sprite reaches past the right side of its
// picture, and past the bottom of it
export const shadowReach = (sprite: Sprite) => sprite.ay * SHADOW_X;
export const shadowDrop = (sprite: Sprite) => sprite.ay * SHADOW_Y;

// How many pixels the picture of a sprite's shadow has per world pixel. Its
// edges are spread out when it is on the map, so it needs fewer than the
// sprite does.
export const SHADOW_SCALE = 2;

// The shadow that a sprite casts, as a picture of its own: wider than the
// sprite's by `shadowReach`, and taller by `shadowDrop`. `unseen` is a
// canvas for all that the sprite draws that has no shadow.
export function shadowImage(
  sprite: Sprite,
  createCanvas: CanvasFactory,
  unseen: Ctx
) {
  if (!sprite.shadow) {
    sprite.shadow = createCanvas(
      Math.ceil((sprite.width + shadowReach(sprite)) * SHADOW_SCALE),
      Math.ceil((sprite.height + shadowDrop(sprite)) * SHADOW_SCALE)
    );
    const ctx = sprite.shadow.getContext("2d");
    if (ctx) {
      ctx.setTransform(SHADOW_SCALE, 0, 0, SHADOW_SCALE, 0, 0);
      castShadows(ctx, () => sprite.draw(unseen, sprite.ax, sprite.ay));
    }
  }
  return sprite.shadow;
}

// Shadows and other see-through parts don't count
function topOf(sprite: Sprite) {
  const { canvas } = sprite;
  const { data } = canvas
    .getContext("2d")!
    .getImageData(0, 0, canvas.width, canvas.height);
  for (let index = 3; index < data.length; index += 4) {
    if (data[index] > 128) {
      const row = Math.floor(index / 4 / canvas.width);
      return Math.max(0, sprite.ay - row / sprite.scale);
    }
  }
  return 0;
}

// `draw` runs again every time the sprite changes resolution, so it has to
// draw the exact same picture each time
function makeSprite(
  createCanvas: CanvasFactory,
  tiles: number,
  maxHeight: number,
  draw: (ctx: Ctx, ox: number, oy: number) => void
): Sprite {
  const width = tiles * TILE_W + PADDING * 2;
  const height = maxHeight + tiles * TILE_H + PADDING * 2;
  const sprite: Sprite = {
    canvas: createCanvas(1, 1),
    scale: 0,
    theme: null,
    width,
    height,
    ax: tiles * HALF_W + PADDING,
    ay: maxHeight + PADDING,
    top: 0,
    draw,
    shadow: null,
    createCanvas,
  };
  paint(sprite, MIN_SPRITE_SCALE);
  sprite.top = topOf(sprite);
  return sprite;
}

function circle(ctx: Ctx, x: number, y: number, radius: number, fill: string) {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = ink(fill);
  ctx.fill();
  outline(ctx);
}

function groundShadow(ctx: Ctx, x: number, y: number, rx: number) {
  // Where the sun shines, everything has the shadow of its shape
  if (currentTheme().sunlight) {
    return;
  }
  ctx.beginPath();
  ctx.ellipse(x, y, rx, rx / 2, 0, 0, Math.PI * 2);
  ctx.fillStyle = ink("rgba(0, 0, 0, 0.16)");
  ctx.fill();
}

function pickTree(rng: Rng, trees: TreeSpec[]): TreeSpec {
  let total = 0;
  for (const tree of trees) {
    total += tree.weight;
  }
  let roll = rng() * total;
  for (const tree of trees) {
    roll -= tree.weight;
    if (roll <= 0) {
      return tree;
    }
  }
  return trees[trees.length - 1]!;
}

function coniferTiers(
  ctx: Ctx,
  x: number,
  y: number,
  color: string,
  scale: number,
  tiers: number,
  snowy: boolean
) {
  for (let tier = 0; tier < tiers; tier++) {
    const half = (6.5 - tier * 1.5) * scale;
    const base = y - (3 + tier * 5) * scale;
    ctx.beginPath();
    ctx.moveTo(x - half, base);
    ctx.lineTo(x + half, base);
    ctx.lineTo(x, base - 9 * scale);
    ctx.closePath();
    ctx.fillStyle = ink(shade(color, 0.8 + tier * 0.12));
    ctx.fill();
    if (snowy) {
      ctx.beginPath();
      ctx.moveTo(x - half * 0.62, base - 9 * scale * 0.38);
      ctx.lineTo(x - half * 0.2, base - 9 * scale * 0.3);
      ctx.lineTo(x + half * 0.15, base - 9 * scale * 0.42);
      ctx.lineTo(x + half * 0.62, base - 9 * scale * 0.38);
      ctx.lineTo(x, base - 9 * scale);
      ctx.closePath();
      ctx.fillStyle = ink("#f4f8fb");
      ctx.fill();
    }
  }
}

function palmFronds(
  ctx: Ctx,
  x: number,
  top: number,
  color: string,
  scale: number,
  fronds: [number, number, string][]
) {
  ctx.lineWidth = 2.4 * scale;
  ctx.lineCap = "round";
  for (const [dx, dy, frond] of fronds) {
    ctx.strokeStyle = ink(frond);
    ctx.beginPath();
    ctx.moveTo(x + scale, top);
    ctx.quadraticCurveTo(
      x + scale + dx * 0.55 * scale,
      top + (dy - 5) * 0.6 * scale,
      x + scale + dx * scale,
      top + dy * scale
    );
    ctx.stroke();
  }
  ctx.lineCap = "butt";
}

function drawSaguaroCactus(
  ctx: Ctx,
  x: number,
  y: number,
  color: string,
  scale: number
) {
  ctx.fillStyle = ink(color);
  ctx.beginPath();
  ctx.roundRect(x - 1.6 * scale, y - 12 * scale, 3.2 * scale, 12 * scale, 1.6);
  ctx.roundRect(x - 5 * scale, y - 9 * scale, 2.2 * scale, 5 * scale, 1.1);
  ctx.roundRect(x - 5 * scale, y - 5.6 * scale, 4 * scale, 2 * scale, 1);
  ctx.roundRect(
    x + 2.8 * scale,
    y - 10.5 * scale,
    2.2 * scale,
    4.5 * scale,
    1.1
  );
  ctx.roundRect(x + 1 * scale, y - 7.6 * scale, 4 * scale, 2 * scale, 1);
  ctx.fill();
  outline(ctx);
}

function treeShadow(kind: TreeKind, scale: number) {
  if (kind === "cactus" || kind === "barrelCactus") {
    return 4 * scale;
  }
  if (
    kind === "bush" ||
    kind === "snowBush" ||
    kind === "thornBush" ||
    kind === "fernBush"
  ) {
    return 5 * scale;
  }
  return 6 * scale;
}

const BARK = "#6b4a2b";

// How far out, in tiles, something is that is this many pixels to the side
// of its middle on the screen
const out = (pixels: number) => pixels / (HALF_W * Math.SQRT2);

// The trunk of a tree: a thin post with four sides
function trunk(
  ctx: Ctx,
  x: number,
  y: number,
  height: number,
  scale: number,
  color = BARK
) {
  const half = out(1.5 * scale);
  turned(
    ctx,
    x,
    y,
    [
      [0, half],
      [height * scale, half * 0.8],
    ],
    () => color,
    4,
    null,
    Math.PI / 4
  );
}

// The trunk of a tree with a round crown: as round as the crown, and thin.
// A birch has dark marks on its bark.
function stem(
  ctx: Ctx,
  x: number,
  y: number,
  height: number,
  scale: number,
  color = BARK,
  marks = false
) {
  cylinder(ctx, x, y, 0, 0, out(0.85 * scale), 0, height * scale, color, color);
  if (marks) {
    ctx.fillStyle = ink("#3a3a3a");
    for (const mark of [1.2, 2.9, 4.4]) {
      ctx.fillRect(
        x - 0.75 * scale,
        y - mark * scale,
        (mark === 2.9 ? 1.5 : 1) * scale,
        0.55 * scale
      );
    }
  }
}

// The crown of a tree: a smooth ball, `wide` pixels from its middle to its
// side and `tall` pixels from its middle to its top, with its middle `z`
// pixels up and `aside` pixels to the right. `cap` is the color of the top
// of it, where that isn't the color of the rest.
function crown(
  ctx: Ctx,
  x: number,
  y: number,
  z: number,
  wide: number,
  tall: number,
  scale: number,
  color: string,
  cap: string | null = null,
  aside = 0
) {
  ball(
    ctx,
    x + aside * scale,
    y,
    z * scale,
    wide * scale,
    tall * scale,
    color,
    cap
  );
}

// The tiers of a conifer: cones on top of each other, each smaller
function tiers(
  ctx: Ctx,
  x: number,
  y: number,
  count: number,
  scale: number,
  color: string,
  snowy: boolean
) {
  for (let tier = 0; tier < count; tier++) {
    const far = out((7 - tier * 1.6) * scale);
    const base = (3.5 + tier * 5) * scale;
    const tip = base + 9 * scale;
    const green = shade(color, 0.92 + tier * 0.1);
    turned(
      ctx,
      x,
      y,
      [
        [base, far],
        [tip, 0],
      ],
      () => green
    );
    if (snowy) {
      turned(
        ctx,
        x,
        y,
        [
          [base + 4 * scale, far * 0.6],
          [tip + 0.3 * scale, 0],
        ],
        () => SNOW
      );
    }
  }
}

// The kinds of tree that are built as solids, in the map's perspective: a
// trunk with a smooth ball for a crown, cones for a conifer and blocks for a
// cactus. Each is as light as the way it faces.
function solidTree(
  ctx: Ctx,
  x: number,
  y: number,
  kind: TreeKind,
  color: string,
  scale: number
): boolean {
  const block = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    z0: number,
    z1: number
  ) =>
    box(
      ctx,
      x,
      y,
      out(x0 * scale),
      out(y0 * scale),
      out(x1 * scale),
      out(y1 * scale),
      z0 * scale,
      z1 * scale,
      color
    );
  switch (kind) {
    case "round":
    case "roundAutumn":
      stem(ctx, x, y, 6, scale);
      crown(ctx, x, y, 10.2, 7, 7, scale, color);
      return true;
    case "roundSnowCap":
      stem(ctx, x, y, 6, scale);
      crown(ctx, x, y, 10.2, 7, 7, scale, color, SNOW);
      return true;
    case "roundDark":
      stem(ctx, x, y, 6, scale);
      crown(ctx, x, y, 10.4, 7.2, 7.2, scale, color);
      return true;
    case "emergent":
      stem(ctx, x, y, 15, scale);
      crown(ctx, x, y, 20, 7.5, 7.5, scale, color);
      return true;
    case "birch":
      stem(ctx, x, y, 8, scale, "#ece8e0", true);
      crown(ctx, x, y, 12.2, 4.7, 6.4, scale, color);
      return true;
    case "poplar":
      stem(ctx, x, y, 5, scale);
      crown(ctx, x, y, 12, 4, 9, scale, color);
      return true;
    case "bush":
      crown(ctx, x, y, 3.6, 5, 4.2, scale, color);
      crown(ctx, x, y, 2.4, 3, 2.8, scale, color, null, 3.6);
      return true;
    case "snowBush":
      crown(ctx, x, y, 3.6, 5, 4.2, scale, color, SNOW);
      crown(ctx, x, y, 2.4, 3, 2.8, scale, color, SNOW, 3.6);
      return true;
    case "acacia":
      stem(ctx, x, y, 10, scale);
      crown(ctx, x, y, 12, 8.5, 4.6, scale, color);
      return true;
    case "conifer":
      trunk(ctx, x, y, 4, scale);
      tiers(ctx, x, y, 3, scale, color, false);
      return true;
    case "snowy":
      trunk(ctx, x, y, 4, scale);
      tiers(ctx, x, y, 3, scale, color, true);
      return true;
    case "tallSpruce":
      trunk(ctx, x, y, 4, scale);
      tiers(ctx, x, y, 4, scale, color, true);
      return true;
    case "cactus":
      // The arm at the back, the stem, and the arm at the front
      block(1.6, -1.2, 4.6, 1.2, 6, 8);
      block(3, -1.2, 5.4, 1.2, 8, 11);
      block(-1.6, -1.6, 1.6, 1.6, 0, 13);
      block(-1.2, 1.6, 1.2, 4.6, 4, 6);
      block(-1.2, 3, 1.2, 5.4, 6, 9.5);
      return true;
    case "barrelCactus":
      crown(ctx, x, y, 5.5, 4, 5.6, scale, color);
      return true;
    default:
      return false;
  }
}

// A tree stands on the ground at (x, y). Most kinds are solids. The rest,
// which are made of leaves and twigs, are flat pictures that stand up.
function drawTree(
  ctx: Ctx,
  x: number,
  y: number,
  kind: TreeKind,
  color: string,
  scale: number
) {
  groundShadow(ctx, x, y, treeShadow(kind, scale));
  if (solidTree(ctx, x, y, kind, color, scale)) {
    return;
  }
  upright(ctx, x, y, (onto) => paintTree(onto, x, y, kind, color, scale));
}

function paintTree(
  ctx: Ctx,
  x: number,
  y: number,
  kind: TreeKind,
  color: string,
  scale: number
) {
  if (kind === "cactus") {
    drawSaguaroCactus(ctx, x, y, color, scale);
    return;
  }

  if (kind === "barrelCactus") {
    ctx.fillStyle = ink(color);
    ctx.beginPath();
    ctx.ellipse(x, y - 7 * scale, 4 * scale, 5.5 * scale, 0, 0, Math.PI * 2);
    ctx.fill();
    outline(ctx);
    ctx.strokeStyle = ink(shade(color, 0.75));
    ctx.lineWidth = 0.8 * scale;
    for (const t of [-3, 0, 3]) {
      ctx.beginPath();
      ctx.moveTo(x + t * scale, y - 12 * scale);
      ctx.lineTo(x + t * scale, y - 2 * scale);
      ctx.stroke();
    }
    return;
  }

  if (kind === "palm") {
    const top = y - 15 * scale;
    ctx.strokeStyle = ink("#8a6a45");
    ctx.lineWidth = 1.8 * scale;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + 2.5 * scale, y - 8 * scale, x + scale, top);
    ctx.stroke();
    palmFronds(ctx, x, top, color, scale, [
      [-8, 3, shade(color, 0.8)],
      [8.5, 3.5, shade(color, 0.8)],
      [-7, -3.5, color],
      [7.5, -3, color],
      [-3, 6, shade(color, 0.9)],
      [4, 6.5, shade(color, 0.9)],
      [0.5, -6, shade(color, 1.1)],
    ]);
    return;
  }

  if (kind === "datePalm") {
    const top = y - 20 * scale;
    ctx.strokeStyle = ink("#7a5a38");
    ctx.lineWidth = 2 * scale;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + 0.5 * scale, top);
    ctx.stroke();
    palmFronds(ctx, x, top, color, scale, [
      [-11, 5, shade(color, 0.78)],
      [11, 5.5, shade(color, 0.78)],
      [-9, -2, color],
      [9.5, -1.5, color],
      [-5, 8, shade(color, 0.88)],
      [5.5, 8.5, shade(color, 0.88)],
      [-2, -7, shade(color, 1.05)],
      [2.5, -7.5, shade(color, 1.05)],
      [0, 9, shade(color, 0.82)],
    ]);
    return;
  }

  if (
    kind === "bush" ||
    kind === "snowBush" ||
    kind === "thornBush" ||
    kind === "fernBush"
  ) {
    const base = y - 3 * scale;
    circle(ctx, x + 1 * scale, base - 3 * scale, 5 * scale, shade(color, 0.82));
    circle(ctx, x - 2.5 * scale, base - 2 * scale, 4 * scale, color);
    circle(
      ctx,
      x + 3 * scale,
      base - 1.5 * scale,
      3.5 * scale,
      shade(color, 1.05)
    );
    if (kind === "snowBush") {
      circle(ctx, x - 1 * scale, base - 4.5 * scale, 3 * scale, "#f2f6fa");
      circle(ctx, x + 2 * scale, base - 3.5 * scale, 2.2 * scale, "#f4f8fb");
    }
    if (kind === "thornBush") {
      ctx.strokeStyle = ink(shade(color, 0.55));
      ctx.lineWidth = 0.9 * scale;
      for (const [dx, dy] of [
        [-4, -6],
        [3, -7],
        [-1, -8],
        [5, -4],
      ]) {
        ctx.beginPath();
        ctx.moveTo(x + dx * scale * 0.3, base - 2 * scale);
        ctx.lineTo(x + dx * scale * 0.5, base + dy * scale * 0.35);
        ctx.stroke();
      }
    }
    if (kind === "fernBush") {
      ctx.lineWidth = 1.6 * scale;
      ctx.lineCap = "round";
      for (const [dx, lift] of [
        [-5, 7],
        [-2, 9],
        [2, 8],
        [5, 7],
      ]) {
        ctx.strokeStyle = ink(shade(color, lift > 8 ? 1.08 : 0.88));
        ctx.beginPath();
        ctx.moveTo(x, base - 1 * scale);
        ctx.quadraticCurveTo(
          x + dx * 0.4 * scale,
          base - lift * 0.5 * scale,
          x + dx * scale,
          base - lift * scale
        );
        ctx.stroke();
      }
      ctx.lineCap = "butt";
    }
    return;
  }

  if (kind === "acacia") {
    ctx.fillStyle = ink("#6b4a2b");
    ctx.fillRect(x - 0.8 * scale, y - 10 * scale, 1.6 * scale, 10 * scale);
    ctx.beginPath();
    ctx.ellipse(x, y - 12 * scale, 9 * scale, 3.5 * scale, 0, 0, Math.PI * 2);
    ctx.fillStyle = ink(shade(color, 0.82));
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(
      x - 2 * scale,
      y - 12.5 * scale,
      6 * scale,
      2.8 * scale,
      0,
      0,
      Math.PI * 2
    );
    ctx.fillStyle = ink(color);
    ctx.fill();
    return;
  }

  if (kind === "banana") {
    ctx.fillStyle = ink("#6b4a2b");
    ctx.fillRect(x - 1.2 * scale, y - 6 * scale, 2.4 * scale, 6 * scale);
    ctx.lineWidth = 2.8 * scale;
    ctx.lineCap = "round";
    for (const [dx, dy, leaf] of [
      [-9, -14, shade(color, 0.78)],
      [9, -13, shade(color, 0.8)],
      [-6, -16, color],
      [7, -15, color],
      [0, -17, shade(color, 1.06)],
    ] as const) {
      ctx.strokeStyle = ink(leaf);
      ctx.beginPath();
      ctx.moveTo(x, y - 6 * scale);
      ctx.quadraticCurveTo(
        x + dx * 0.45 * scale,
        y - (10 + dy * 0.15) * scale,
        x + dx * scale,
        y + dy * scale
      );
      ctx.stroke();
    }
    ctx.lineCap = "butt";
    return;
  }

  if (kind === "bare") {
    ctx.strokeStyle = ink(color);
    ctx.lineWidth = 1.6 * scale;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x, y - 14 * scale);
    ctx.stroke();
    for (const [dx, dy] of [
      [-7, -11],
      [8, -12],
      [-5, -15],
      [6, -16],
      [-3, -9],
      [4, -10],
    ]) {
      ctx.beginPath();
      ctx.moveTo(x, y - 11 * scale);
      ctx.lineTo(x + dx * scale, y + dy * scale);
      ctx.stroke();
    }
    ctx.fillStyle = ink("#f0f4f8");
    for (const [sx, sy] of [
      [-2, -13],
      [3, -14],
      [0, -16],
    ]) {
      circle(ctx, x + sx * scale, y + sy * scale, 1.2 * scale, "#f0f4f8");
    }
    ctx.lineCap = "butt";
    return;
  }

  const trunkBrown = kind === "birch" ? "#e8e4dc" : "#6b4a2b";
  const trunkH =
    kind === "poplar"
      ? 11
      : kind === "emergent"
        ? 18
        : kind === "birch"
          ? 6
          : 5;
  ctx.fillStyle = ink(trunkBrown);
  ctx.fillRect(x - 1 * scale, y - trunkH * scale, 2 * scale, trunkH * scale);
  if (kind === "birch") {
    ctx.fillStyle = ink("#2a2a2a");
    for (const mark of [-4, -2, 0]) {
      ctx.fillRect(x - 0.4 * scale, y + mark * scale, 0.8 * scale, 0.6 * scale);
    }
  }

  if (kind === "birch") {
    // A slim crown over the white trunk, as flat as the other trees
    ctx.beginPath();
    ctx.ellipse(x, y - 11.5 * scale, 4.4 * scale, 6 * scale, 0, 0, Math.PI * 2);
    ctx.fillStyle = ink(shade(color, 0.85));
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(
      x - 1 * scale,
      y - 12.5 * scale,
      3 * scale,
      4.4 * scale,
      0,
      0,
      Math.PI * 2
    );
    ctx.fillStyle = ink(color);
    ctx.fill();
    return;
  }

  if (kind === "round" || kind === "roundAutumn") {
    circle(ctx, x, y - 10 * scale, 6.5 * scale, shade(color, 0.85));
    circle(ctx, x - 1.5 * scale, y - 11.5 * scale, 4.2 * scale, color);
    return;
  }

  if (kind === "roundSnowCap") {
    circle(ctx, x, y - 10 * scale, 6.5 * scale, shade(color, 0.85));
    circle(ctx, x - 1.5 * scale, y - 11.5 * scale, 4.2 * scale, color);
    ctx.beginPath();
    ctx.moveTo(x - 4 * scale, y - 14 * scale);
    ctx.lineTo(x + 1 * scale, y - 17 * scale);
    ctx.lineTo(x + 5 * scale, y - 13.5 * scale);
    ctx.lineTo(x - 1 * scale, y - 11 * scale);
    ctx.closePath();
    ctx.fillStyle = ink("#f4f8fb");
    ctx.fill();
    return;
  }

  if (kind === "roundDark") {
    circle(ctx, x, y - 10 * scale, 6.5 * scale, shade(color, 0.75));
    circle(ctx, x - 1.5 * scale, y - 11.5 * scale, 4.5 * scale, color);
    circle(
      ctx,
      x + 1 * scale,
      y - 13.5 * scale,
      3.2 * scale,
      shade(color, 1.35)
    );
    return;
  }

  if (kind === "poplar") {
    ctx.beginPath();
    ctx.ellipse(x, y - 14 * scale, 2.8 * scale, 7.5 * scale, 0, 0, Math.PI * 2);
    ctx.fillStyle = ink(shade(color, 0.82));
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(
      x - 0.5 * scale,
      y - 15 * scale,
      2 * scale,
      6 * scale,
      0,
      0,
      Math.PI * 2
    );
    ctx.fillStyle = ink(color);
    ctx.fill();
    return;
  }

  if (kind === "emergent") {
    circle(ctx, x, y - 20 * scale, 7.5 * scale, shade(color, 0.82));
    circle(ctx, x - 2 * scale, y - 21.5 * scale, 5.5 * scale, color);
    circle(ctx, x + 2.5 * scale, y - 19 * scale, 4 * scale, shade(color, 1.08));
    return;
  }

  if (kind === "conifer") {
    coniferTiers(ctx, x, y, color, scale, 3, false);
    return;
  }

  if (kind === "snowy") {
    coniferTiers(ctx, x, y, color, scale, 3, true);
    return;
  }

  if (kind === "tallSpruce") {
    coniferTiers(ctx, x, y, color, scale, 4, true);
  }
}

// A few trees scattered over an area of `tiles` by `tiles` tiles, drawn back
// to front. `keep` lets callers leave room for something else.
function drawTrees(
  ctx: Ctx,
  ox: number,
  oy: number,
  rng: Rng,
  count: number,
  tiles: number,
  keep: (x: number, y: number) => boolean = () => true
) {
  const trees: {
    x: number;
    y: number;
    kind: TreeKind;
    color: string;
    scale: number;
  }[] = [];
  for (
    let attempt = 0;
    attempt < count * 6 && trees.length < count;
    attempt++
  ) {
    const x = 0.16 + rng() * (tiles - 0.32);
    const y = 0.16 + rng() * (tiles - 0.32);
    if (keep(x, y)) {
      const spec = pickTree(rng, look.trees);
      trees.push({
        x,
        y,
        kind: spec.kind,
        color: spec.color,
        scale: 0.85 + rng() * 0.35,
      });
    }
  }
  trees.sort((a, b) => a.x + a.y - (b.x + b.y));
  for (const tree of trees) {
    drawTree(
      ctx,
      ox + (tree.x - tree.y) * HALF_W,
      oy + (tree.x + tree.y) * HALF_H,
      tree.kind,
      tree.color,
      tree.scale
    );
  }
}

// The climate that the sprite being drawn is for. Sprites are drawn again
// when the map is zoomed in, long after they were made, so every sprite
// sets this itself before it draws.
let look: Look = LOOKS.normal;

const OFFICES = ["#cfd6de", "#d9cfc3", "#b9c7d6", "#e4dccb"];

const BRICK = "#9a6b55";
const DOOR = "#7a5236";

// How thick the slab of a flat roof is
const FLAT_ROOF = 2.5;

// The roof of a house: pitched, or a flat slab where houses are built
// that way
function houseGable(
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
  if (look.flatRoofs) {
    box(ctx, ox, oy, x0, y0, x1, y1, z, z + FLAT_ROOF, color);
  } else {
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
  }
}

function houseHip(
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
  if (look.flatRoofs) {
    box(ctx, ox, oy, x0, y0, x1, y1, z, z + FLAT_ROOF, color);
  } else {
    hipRoof(ctx, ox, oy, x0, y0, x1, y1, z, rise, color);
  }
}

// A chimney standing on the front slope of a roof
function chimney(
  ctx: Ctx,
  ox: number,
  oy: number,
  x: number,
  y: number,
  z0: number,
  z1: number
) {
  if (look.flatRoofs) {
    return;
  }
  box(ctx, ox, oy, x, y, x + 0.08, y + 0.08, z0, z1, BRICK, shade(BRICK, 0.7));
}

// Every kind of building comes in a few shapes, each in a few colors, so
// that no two streets look the same. `shape` picks the shape.
function drawCottage(
  ctx: Ctx,
  ox: number,
  oy: number,
  color: number,
  shape: number
) {
  const wall = look.walls[(color + shape) % look.walls.length];
  const roof = look.roofs[color % look.roofs.length];
  groundShadow(ctx, ox, oy + HALF_H + 3, 19);

  if (shape === 1) {
    // A long bungalow
    box(ctx, ox, oy, 0.14, 0.3, 0.86, 0.72, 0, 7, wall);
    windowBand(ctx, ox, oy, "left", 0.22, 0.36, 0.72, 2.5, 5.5, GLASS);
    windowBand(ctx, ox, oy, "left", 0.45, 0.55, 0.72, 0, 5, DOOR);
    windowBand(ctx, ox, oy, "left", 0.64, 0.78, 0.72, 2.5, 5.5, GLASS);
    windowBand(ctx, ox, oy, "right", 0.42, 0.6, 0.86, 2.5, 5.5, GLASS);
    houseGable(ctx, ox, oy, 0.1, 0.26, 0.9, 0.76, 7, 7, roof, wall);
    chimney(ctx, ox, oy, 0.24, 0.58, 10.5, 16);
  } else if (shape === 2) {
    // Two wings in an L
    box(ctx, ox, oy, 0.16, 0.18, 0.84, 0.54, 0, 8, wall);
    windowBand(ctx, ox, oy, "left", 0.22, 0.36, 0.54, 3, 6, GLASS);
    if (!look.flatRoofs) {
      gableRoof(ctx, ox, oy, 0.12, 0.14, 0.88, 0.58, 8, 7, roof, wall);
    }
    // Under one flat roof, the walls of both wings line up as well
    const side = look.flatRoofs ? 0.84 : 0.82;
    box(ctx, ox, oy, 0.46, 0.5, side, 0.86, 0, 8, wall);
    windowBand(ctx, ox, oy, "left", 0.56, 0.72, 0.86, 3, 6, GLASS);
    windowBand(ctx, ox, oy, "right", 0.62, 0.72, side, 0, 5, DOOR);
    if (look.flatRoofs) {
      // One slab over both wings, in two parts that share their far edge
      box(ctx, ox, oy, 0.12, 0.14, 0.88, 0.58, 8, 8 + FLAT_ROOF, roof);
      box(ctx, ox, oy, 0.42, 0.5, 0.88, 0.9, 8, 8 + FLAT_ROOF, roof);
    } else {
      gableRoof(ctx, ox, oy, 0.42, 0.46, 0.86, 0.9, 8, 7, roof, wall, false);
    }
  } else if (shape === 3) {
    // A square villa of two floors, under a roof that comes to a point
    box(ctx, ox, oy, 0.22, 0.22, 0.78, 0.78, 0, 13, wall);
    windowBand(ctx, ox, oy, "left", 0.45, 0.55, 0.78, 0, 5.5, DOOR);
    windowBand(ctx, ox, oy, "left", 0.28, 0.38, 0.78, 2.5, 5.5, GLASS);
    windowBand(ctx, ox, oy, "right", 0.3, 0.44, 0.78, 2.5, 5.5, GLASS);
    windowBand(ctx, ox, oy, "right", 0.56, 0.7, 0.78, 2.5, 5.5, GLASS);
    for (const side of ["left", "right"] as const) {
      windowBand(ctx, ox, oy, side, 0.3, 0.44, 0.78, 8, 11, GLASS);
      windowBand(ctx, ox, oy, side, 0.56, 0.7, 0.78, 8, 11, GLASS);
    }
    houseHip(ctx, ox, oy, 0.17, 0.17, 0.83, 0.83, 13, 9, roof);
  } else if (shape === 4) {
    // Two small houses that share a wall
    [0.1, 0.52].forEach((from, index) => {
      const own = look.walls[(color + shape + index) % look.walls.length];
      box(ctx, ox, oy, from, 0.26, from + 0.38, 0.78, 0, 8, own);
      windowBand(
        ctx,
        ox,
        oy,
        "left",
        from + 0.06,
        from + 0.15,
        0.78,
        0,
        5,
        DOOR
      );
      windowBand(
        ctx,
        ox,
        oy,
        "left",
        from + 0.2,
        from + 0.32,
        0.78,
        2.5,
        5.5,
        GLASS
      );
      houseGable(
        ctx,
        ox,
        oy,
        from - 0.03,
        0.22,
        from + 0.41,
        0.82,
        8,
        7,
        look.roofs[(color + index) % look.roofs.length],
        own,
        false
      );
    });
    windowBand(ctx, ox, oy, "right", 0.4, 0.6, 0.9, 2.5, 5.5, GLASS);
  } else if (shape === 5) {
    // A small house at the back of a garden
    box(ctx, ox, oy, 0.12, 0.12, 0.62, 0.62, 0, 8, wall);
    windowBand(ctx, ox, oy, "left", 0.3, 0.4, 0.62, 0, 5, DOOR);
    windowBand(ctx, ox, oy, "right", 0.26, 0.46, 0.62, 2.5, 5.5, GLASS);
    houseGable(
      ctx,
      ox,
      oy,
      0.08,
      0.08,
      0.66,
      0.66,
      8,
      7,
      roof,
      wall,
      color % 2 === 0
    );
    drawTree(
      ctx,
      ox + (0.8 - 0.42) * HALF_W,
      oy + (0.8 + 0.42) * HALF_H,
      look.leafy.kind,
      look.leafy.color,
      0.75
    );
    drawTree(
      ctx,
      ox + (0.36 - 0.82) * HALF_W,
      oy + (0.36 + 0.82) * HALF_H,
      color % 2 === 1 ? look.conifer.kind : look.leafy.kind,
      color % 2 === 1 ? look.conifer.color : look.leafy.color,
      0.7
    );
  } else {
    box(ctx, ox, oy, 0.24, 0.24, 0.76, 0.76, 0, 8, wall);
    windowBand(ctx, ox, oy, "left", 0.44, 0.56, 0.76, 0, 5, DOOR);
    windowBand(ctx, ox, oy, "right", 0.36, 0.5, 0.76, 3, 6, GLASS);
    houseGable(
      ctx,
      ox,
      oy,
      0.2,
      0.2,
      0.8,
      0.8,
      8,
      8,
      roof,
      wall,
      color % 2 === 0
    );
  }
}

// Townhouses and small blocks of flats
function drawTownhouse(
  ctx: Ctx,
  ox: number,
  oy: number,
  color: number,
  shape: number
) {
  const wall = look.walls[(color + 1 + shape) % look.walls.length];
  const roof = look.roofs[(color + 2) % look.roofs.length];
  groundShadow(ctx, ox, oy + HALF_H + 3, 22);

  if (shape === 1) {
    // A terrace of three floors under a pitched roof, with chimneys
    box(ctx, ox, oy, 0.14, 0.2, 0.86, 0.8, 0, 15, wall);
    for (const z of [3, 9.5]) {
      for (const from of [0.2, 0.43, 0.66]) {
        const isDoor = z === 3 && from === 0.43;
        windowBand(
          ctx,
          ox,
          oy,
          "left",
          from,
          from + (isDoor ? 0.1 : 0.14),
          0.8,
          isDoor ? 0 : z,
          z + 3.5,
          isDoor ? DOOR : GLASS
        );
      }
      windowBand(ctx, ox, oy, "right", 0.28, 0.44, 0.86, z, z + 3.5, GLASS);
      windowBand(ctx, ox, oy, "right", 0.56, 0.72, 0.86, z, z + 3.5, GLASS);
    }
    houseGable(ctx, ox, oy, 0.1, 0.16, 0.9, 0.84, 15, 8, roof, wall);
    chimney(ctx, ox, oy, 0.26, 0.6, 19, 26);
    chimney(ctx, ox, oy, 0.66, 0.6, 19, 26);
  } else if (shape === 2) {
    // A block of flats with balconies
    box(ctx, ox, oy, 0.14, 0.14, 0.86, 0.86, 0, 24, wall);
    for (const z of [3, 10, 17]) {
      windowBand(ctx, ox, oy, "left", 0.2, 0.8, 0.86, z, z + 4, GLASS);
      windowBand(ctx, ox, oy, "right", 0.22, 0.46, 0.86, z, z + 4, GLASS);
      windowBand(ctx, ox, oy, "right", 0.54, 0.78, 0.86, z, z + 4, GLASS);
      if (z > 3) {
        box(ctx, ox, oy, 0.2, 0.86, 0.8, 0.93, z - 1.5, z + 0.5, "#ece7dc");
      }
    }
    box(
      ctx,
      ox,
      oy,
      0.12,
      0.12,
      0.88,
      0.88,
      24,
      25.5,
      shade(wall, 0.92),
      shade(roof, 0.9)
    );
    box(ctx, ox, oy, 0.3, 0.3, 0.5, 0.5, 25.5, 29, "#9aa3ad");
  } else if (shape === 3) {
    // Two floors at the front, with more flats set back above them
    box(ctx, ox, oy, 0.14, 0.14, 0.86, 0.86, 0, 11, wall, "#b8b2a4");
    for (const side of ["left", "right"] as const) {
      windowBand(ctx, ox, oy, side, 0.2, 0.42, 0.86, 3, 7.5, GLASS);
      windowBand(ctx, ox, oy, side, 0.56, 0.8, 0.86, 3, 7.5, GLASS);
    }
    windowBand(ctx, ox, oy, "left", 0.45, 0.53, 0.86, 0, 6, DOOR);
    const upper = look.walls[(color + shape + 2) % look.walls.length];
    box(ctx, ox, oy, 0.14, 0.14, 0.64, 0.64, 11, 23, upper, shade(roof, 0.9));
    for (const z of [13.5, 18.5]) {
      windowBand(ctx, ox, oy, "left", 0.2, 0.58, 0.64, z, z + 3, GLASS);
      windowBand(ctx, ox, oy, "right", 0.2, 0.58, 0.64, z, z + 3, GLASS);
    }
    cylinder(ctx, ox, oy, 0.76, 0.76, 0.045, 11, 14.5, "#4f9a3f");
  } else if (shape === 4) {
    // An older block, with rooms under a steep roof
    box(ctx, ox, oy, 0.16, 0.16, 0.84, 0.84, 0, 14, wall);
    for (const z of [2.5, 8.5]) {
      for (const from of [0.22, 0.44, 0.66]) {
        windowBand(
          ctx,
          ox,
          oy,
          "left",
          from,
          from + 0.12,
          0.84,
          z,
          z + 3.5,
          GLASS
        );
        windowBand(
          ctx,
          ox,
          oy,
          "right",
          from,
          from + 0.12,
          0.84,
          z,
          z + 3.5,
          GLASS
        );
      }
    }
    quad(
      ctx,
      ox,
      oy,
      [
        [0.14, 0.86, 14],
        [0.86, 0.86, 14],
        [0.74, 0.74, 21],
        [0.26, 0.74, 21],
      ],
      roof
    );
    quad(
      ctx,
      ox,
      oy,
      [
        [0.86, 0.14, 14],
        [0.86, 0.86, 14],
        [0.74, 0.74, 21],
        [0.74, 0.26, 21],
      ],
      shade(roof, 0.75)
    );
    quad(
      ctx,
      ox,
      oy,
      [
        [0.26, 0.26, 21],
        [0.74, 0.26, 21],
        [0.74, 0.74, 21],
        [0.26, 0.74, 21],
      ],
      shade(roof, 1.12)
    );
    for (const from of [0.3, 0.6]) {
      windowBand(
        ctx,
        ox,
        oy,
        "left",
        from,
        from + 0.1,
        0.81,
        15.5,
        18.5,
        "#f3ead9"
      );
      windowBand(
        ctx,
        ox,
        oy,
        "right",
        from,
        from + 0.1,
        0.81,
        15.5,
        18.5,
        "#d9cfbd"
      );
    }
  } else {
    box(ctx, ox, oy, 0.16, 0.16, 0.84, 0.84, 0, 18, wall, shade(roof, 0.9));
    for (const z of [4, 11]) {
      for (const side of ["left", "right"] as const) {
        windowBand(ctx, ox, oy, side, 0.24, 0.42, 0.84, z, z + 4, GLASS);
        windowBand(ctx, ox, oy, side, 0.56, 0.74, 0.84, z, z + 4, GLASS);
      }
    }
    box(ctx, ox, oy, 0.14, 0.14, 0.86, 0.86, 18, 19.5, shade(roof, 1.05));
  }
}

function drawOffice(
  ctx: Ctx,
  ox: number,
  oy: number,
  color: number,
  shape: number
) {
  const wall = OFFICES[(color + shape) % OFFICES.length];
  const height = 30 + (color % 3) * 5;
  groundShadow(ctx, ox, oy + HALF_H + 3, 23);

  if (shape === 1) {
    // Tall windows between piers, under a heavy cornice
    const stone = look.walls[(color + 3) % look.walls.length];
    box(ctx, ox, oy, 0.14, 0.14, 0.86, 0.86, 0, height, stone);
    for (const from of [0.2, 0.37, 0.54, 0.71]) {
      for (const side of ["left", "right"] as const) {
        windowBand(
          ctx,
          ox,
          oy,
          side,
          from,
          from + 0.09,
          0.86,
          8,
          height - 3,
          GLASS
        );
      }
    }
    windowBand(ctx, ox, oy, "left", 0.2, 0.8, 0.86, 1.5, 6, shade(GLASS, 0.8));
    windowBand(ctx, ox, oy, "right", 0.2, 0.8, 0.86, 1.5, 6, shade(GLASS, 0.8));
    box(
      ctx,
      ox,
      oy,
      0.11,
      0.11,
      0.89,
      0.89,
      height,
      height + 2.5,
      shade(stone, 0.9),
      shade(stone, 0.8)
    );
  } else if (shape === 2) {
    // A slab at the back, behind a low glass hall
    box(
      ctx,
      ox,
      oy,
      0.14,
      0.14,
      0.86,
      0.56,
      0,
      height + 6,
      wall,
      shade(wall, 1.2)
    );
    for (let z = 15; z + 4 < height + 6; z += 6.5) {
      windowBand(ctx, ox, oy, "left", 0.2, 0.8, 0.56, z, z + 3.5, GLASS);
    }
    for (let z = 4; z + 4 < height + 6; z += 6.5) {
      windowBand(ctx, ox, oy, "right", 0.19, 0.51, 0.86, z, z + 3.5, GLASS);
    }
    box(
      ctx,
      ox,
      oy,
      0.2,
      0.56,
      0.86,
      0.86,
      0,
      11,
      shade(wall, 0.92),
      "#aab3bd"
    );
    windowBand(ctx, ox, oy, "left", 0.25, 0.81, 0.86, 2, 9, GLASS);
    windowBand(ctx, ox, oy, "right", 0.6, 0.82, 0.86, 2, 9, GLASS);
    box(ctx, ox, oy, 0.3, 0.24, 0.5, 0.44, height + 6, height + 9, "#9aa3ad");
  } else {
    box(ctx, ox, oy, 0.14, 0.14, 0.86, 0.86, 0, height, wall, shade(wall, 1.2));
    for (let z = 4; z + 4 < height; z += 6.5) {
      windowBand(ctx, ox, oy, "left", 0.2, 0.8, 0.86, z, z + 3.5, GLASS);
      windowBand(ctx, ox, oy, "right", 0.2, 0.8, 0.86, z, z + 3.5, GLASS);
    }
    box(ctx, ox, oy, 0.4, 0.4, 0.62, 0.62, height, height + 4, "#9aa3ad");
  }
}

// Rows of windows all the way up both visible sides of a block that isn't
// square
function slabFloors(
  ctx: Ctx,
  ox: number,
  oy: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  z0: number,
  z1: number,
  color: string
) {
  for (let z = z0 + 3; z + 3 <= z1; z += 5.5) {
    windowBand(ctx, ox, oy, "left", x0 + 0.04, x1 - 0.04, y1, z, z + 3, color);
    windowBand(ctx, ox, oy, "right", y0 + 0.04, y1 - 0.04, x1, z, z + 3, color);
  }
}

// Rows of windows all the way up both visible sides of a block
function floors(
  ctx: Ctx,
  ox: number,
  oy: number,
  from: number,
  to: number,
  z0: number,
  z1: number,
  color: string
) {
  for (let z = z0 + 3; z + 3 <= z1; z += 5.5) {
    windowBand(
      ctx,
      ox,
      oy,
      "left",
      from + 0.05,
      to - 0.05,
      to,
      z,
      z + 3,
      color
    );
    windowBand(
      ctx,
      ox,
      oy,
      "right",
      from + 0.05,
      to - 0.05,
      to,
      z,
      z + 3,
      color
    );
  }
}

// A round tower: floors of wall and glass, one on top of the other
function roundFloors(
  ctx: Ctx,
  ox: number,
  oy: number,
  radius: number,
  z0: number,
  z1: number,
  wall: string,
  glass: string,
  every = 5.5
) {
  for (let z = z0; z < z1; z += every) {
    const glassFrom = Math.min(z1, z + every - 3);
    const glassTo = Math.min(z1, z + every);
    cylinder(ctx, ox, oy, 0.5, 0.5, radius, z, glassFrom, wall, wall);
    if (glassTo > glassFrom) {
      cylinder(ctx, ox, oy, 0.5, 0.5, radius, glassFrom, glassTo, glass, glass);
    }
  }
}

const TOWERS = [
  "#d3d9df",
  "#e2d6c2",
  "#bccbd9",
  "#d9d2c6",
  "#e8dcc8",
  "#c4b8a8",
];

function drawTower(
  ctx: Ctx,
  ox: number,
  oy: number,
  color: number,
  shape: number
) {
  const wall = TOWERS[(color + shape) % TOWERS.length];
  const height = 56 + (color % 3) * 7;
  groundShadow(ctx, ox, oy + HALF_H + 3, 24);

  if (shape === 1) {
    // A round tower on a square base
    box(ctx, ox, oy, 0.12, 0.12, 0.88, 0.88, 0, 7, shade(wall, 0.8));
    windowBand(ctx, ox, oy, "left", 0.2, 0.8, 0.88, 1.5, 5.5, GLASS);
    windowBand(ctx, ox, oy, "right", 0.2, 0.8, 0.88, 1.5, 5.5, GLASS);
    roundFloors(ctx, ox, oy, 0.33, 7, height, wall, GLASS);
    cylinder(ctx, ox, oy, 0.5, 0.5, 0.33, height, height + 2, wall);
    cylinder(ctx, ox, oy, 0.5, 0.5, 0.12, height + 2, height + 6, "#8f98a3");
  } else if (shape === 2) {
    // Two slim towers, the one at the back taller than the other
    box(ctx, ox, oy, 0.1, 0.1, 0.9, 0.9, 0, 6, shade(wall, 0.8));
    box(
      ctx,
      ox,
      oy,
      0.14,
      0.14,
      0.54,
      0.54,
      6,
      height + 8,
      wall,
      shade(wall, 1.15)
    );
    floors(ctx, ox, oy, 0.14, 0.54, 6, height + 8, GLASS);
    box(
      ctx,
      ox,
      oy,
      0.26,
      0.26,
      0.42,
      0.42,
      height + 8,
      height + 12,
      "#8f98a3"
    );
    const other = TOWERS[(color + shape + 1) % TOWERS.length];
    box(
      ctx,
      ox,
      oy,
      0.48,
      0.48,
      0.86,
      0.86,
      6,
      height - 12,
      other,
      shade(other, 1.15)
    );
    floors(ctx, ox, oy, 0.48, 0.86, 6, height - 12, GLASS);
    box(ctx, ox, oy, 0.6, 0.6, 0.74, 0.74, height - 12, height - 9, "#a9b1ba");
  } else if (shape === 3) {
    // A wide slab with a low wing in front
    const h = 50 + (color % 3) * 5;
    box(ctx, ox, oy, 0.1, 0.1, 0.9, 0.9, 0, 6, shade(wall, 0.8));
    box(ctx, ox, oy, 0.14, 0.3, 0.86, 0.7, 6, h, wall, shade(wall, 1.12));
    for (let z = 10; z + 4 <= h; z += 6) {
      windowBand(ctx, ox, oy, "left", 0.2, 0.8, 0.7, z, z + 3, GLASS);
      windowBand(ctx, ox, oy, "right", 0.35, 0.65, 0.86, z, z + 3, GLASS);
    }
    box(ctx, ox, oy, 0.22, 0.58, 0.78, 0.88, 0, 22, shade(wall, 0.92), GLASS);
    windowBand(ctx, ox, oy, "left", 0.3, 0.7, 0.88, 4, 18, shade(GLASS, 0.85));
    windowBand(
      ctx,
      ox,
      oy,
      "right",
      0.62,
      0.84,
      0.78,
      4,
      18,
      shade(GLASS, 0.85)
    );
    box(ctx, ox, oy, 0.3, 0.62, 0.7, 0.84, 22, 24, "#8f98a3");
  } else if (shape === 4) {
    // A tower with three setbacks and a water tank
    const h3 = 38 + (color % 3) * 3;
    const h2 = h3 + 14;
    const h1 = h2 + 12;
    box(ctx, ox, oy, 0.1, 0.1, 0.9, 0.9, 0, 6, shade(wall, 0.8));
    box(ctx, ox, oy, 0.14, 0.14, 0.86, 0.86, 6, h3, wall, shade(wall, 1.1));
    floors(ctx, ox, oy, 0.14, 0.86, 6, h3, GLASS);
    box(ctx, ox, oy, 0.22, 0.22, 0.78, 0.78, h3, h2, wall, shade(wall, 1.12));
    floors(ctx, ox, oy, 0.22, 0.78, h3, h2, GLASS);
    box(ctx, ox, oy, 0.3, 0.3, 0.7, 0.7, h2, h1, wall, shade(wall, 1.15));
    floors(ctx, ox, oy, 0.3, 0.7, h2, h1, GLASS);
    box(ctx, ox, oy, 0.28, 0.28, 0.72, 0.72, h1, h1 + 2, "#8f98a3");
    box(ctx, ox, oy, 0.58, 0.58, 0.68, 0.68, h1 + 2, h1 + 8, "#6b7a88");
    cylinder(ctx, ox, oy, 0.63, 0.63, 0.07, h1 + 8, h1 + 10, "#6b7a88");
  } else if (shape === 5) {
    // A tall block with a lower one in front of it, and plants on both roofs
    const tall = 58 + (color % 3) * 6;
    const low = 34 + (color % 3) * 4;
    box(ctx, ox, oy, 0.1, 0.1, 0.9, 0.9, 0, 6, shade(wall, 0.8));
    box(ctx, ox, oy, 0.14, 0.14, 0.52, 0.52, 6, tall, wall, shade(wall, 1.15));
    floors(ctx, ox, oy, 0.14, 0.52, 6, tall, GLASS);
    box(ctx, ox, oy, 0.14, 0.14, 0.48, 0.48, tall, tall + 3, "#8f98a3");
    cylinder(ctx, ox, oy, 0.31, 0.31, 0.05, tall + 3, tall + 5, "#4f9a3f");
    box(ctx, ox, oy, 0.46, 0.46, 0.86, 0.86, 6, low, wall, shade(wall, 1.08));
    windowBand(ctx, ox, oy, "left", 0.52, 0.8, 0.86, 15, low - 2, GLASS);
    windowBand(ctx, ox, oy, "right", 0.52, 0.8, 0.86, 10, low - 2, GLASS);
    windowBand(ctx, ox, oy, "left", 0.58, 0.68, 0.86, 6, 12, DOOR);
    box(ctx, ox, oy, 0.5, 0.5, 0.82, 0.82, low, low + 2.5, "#8f98a3");
    cylinder(ctx, ox, oy, 0.66, 0.66, 0.04, low + 2.5, low + 4.5, "#5a9a48");
  } else if (shape === 6) {
    // A brick apartment tower with balconies
    const h = 52 + (color % 3) * 7;
    box(ctx, ox, oy, 0.12, 0.12, 0.88, 0.88, 0, 7, shade(wall, 0.8));
    box(ctx, ox, oy, 0.16, 0.16, 0.84, 0.84, 7, h, BRICK, shade(BRICK, 1.08));
    for (let z = 10; z + 3 <= h; z += 7) {
      windowBand(ctx, ox, oy, "left", 0.22, 0.78, 0.84, z, z + 2.5, GLASS);
      windowBand(ctx, ox, oy, "right", 0.22, 0.78, 0.84, z, z + 2.5, GLASS);
      windowBand(
        ctx,
        ox,
        oy,
        "left",
        0.24,
        0.76,
        0.84,
        z + 2.5,
        z + 3.5,
        shade(wall, 1.25)
      );
      windowBand(
        ctx,
        ox,
        oy,
        "right",
        0.24,
        0.76,
        0.84,
        z + 2.5,
        z + 3.5,
        shade(wall, 1.25)
      );
      if (z > 10) {
        box(ctx, ox, oy, 0.2, 0.84, 0.8, 0.9, z - 1.5, z, "#ece7dc");
      }
    }
    if (color % 2 === 0) {
      gableRoof(ctx, ox, oy, 0.14, 0.14, 0.86, 0.86, h, 8, "#6f6b66", BRICK);
      chimney(ctx, ox, oy, 0.28, 0.58, h + 5, h + 11);
    } else {
      box(ctx, ox, oy, 0.3, 0.3, 0.7, 0.7, h, h + 10, wall, shade(wall, 1.1));
      floors(ctx, ox, oy, 0.3, 0.7, h, h + 10, GLASS);
      box(ctx, ox, oy, 0.36, 0.36, 0.64, 0.64, h + 10, h + 12, "#8f98a3");
    }
  } else if (shape === 7) {
    // A round shaft with a wide viewing deck on top
    const h = 48 + (color % 3) * 6;
    box(ctx, ox, oy, 0.12, 0.12, 0.88, 0.88, 0, 7, shade(wall, 0.8));
    roundFloors(ctx, ox, oy, 0.28, 7, h, wall, GLASS, 5);
    cylinder(
      ctx,
      ox,
      oy,
      0.5,
      0.5,
      0.38,
      h - 4,
      h + 2,
      shade(wall, 0.92),
      wall
    );
    cylinder(
      ctx,
      ox,
      oy,
      0.5,
      0.5,
      0.38,
      h + 2,
      h + 6,
      GLASS,
      shade(wall, 0.9)
    );
    cylinder(ctx, ox, oy, 0.5, 0.5, 0.2, h + 6, h + 8, wall);
    box(ctx, ox, oy, 0.42, 0.42, 0.58, 0.58, h + 8, h + 12, "#9aa3ad");
  } else if (shape === 8) {
    // A block with a stepped roof and a billboard
    const h = 54 + (color % 3) * 5;
    box(ctx, ox, oy, 0.12, 0.12, 0.88, 0.88, 0, 7, shade(wall, 0.8));
    box(ctx, ox, oy, 0.18, 0.18, 0.82, 0.82, 7, h, wall, shade(wall, 1.15));
    floors(ctx, ox, oy, 0.18, 0.82, 7, h, GLASS);
    box(ctx, ox, oy, 0.2, 0.2, 0.8, 0.8, h, h + 3, "#8f98a3");
    box(ctx, ox, oy, 0.26, 0.26, 0.74, 0.74, h + 3, h + 5, shade(wall, 0.95));
    box(ctx, ox, oy, 0.32, 0.38, 0.68, 0.72, h + 5, h + 7, shade(wall, 0.88));
    // The sign stands on the roof and faces the street
    const sign = color % 2 === 0 ? "#c8553d" : "#3f8fbf";
    box(
      ctx,
      ox,
      oy,
      0.3,
      0.5,
      0.7,
      0.54,
      h + 7,
      h + 15,
      sign,
      shade(sign, 1.1)
    );
    windowBand(
      ctx,
      ox,
      oy,
      "left",
      0.35,
      0.65,
      0.54,
      h + 10,
      h + 12,
      "#f4f1ea"
    );
  } else {
    box(ctx, ox, oy, 0.12, 0.12, 0.88, 0.88, 0, 7, shade(wall, 0.8));
    windowBand(ctx, ox, oy, "left", 0.2, 0.8, 0.88, 1.5, 5.5, GLASS);
    windowBand(ctx, ox, oy, "right", 0.2, 0.8, 0.88, 1.5, 5.5, GLASS);
    box(
      ctx,
      ox,
      oy,
      0.18,
      0.18,
      0.82,
      0.82,
      7,
      height,
      wall,
      shade(wall, 1.15)
    );
    floors(ctx, ox, oy, 0.18, 0.82, 7, height, GLASS);
    box(ctx, ox, oy, 0.34, 0.34, 0.6, 0.6, height, height + 5, "#8f98a3");
    box(ctx, ox, oy, 0.62, 0.4, 0.72, 0.5, height, height + 3, "#a9b1ba");
  }
}

// [glass, frame] of each skyscraper
const SKYSCRAPERS = [
  ["#6f9cc4", "#dfe6ec"],
  ["#5fa6a2", "#e4e2d8"],
  ["#55647a", "#c6ccd4"],
  ["#8fb4d6", "#f0ead9"],
  ["#4a6b58", "#d4ddd6"],
  ["#8a7355", "#e0d5c8"],
];

// A mast with a red light on top, for the tallest buildings
function mast(ctx: Ctx, ox: number, oy: number, z0: number, z1: number) {
  box(ctx, ox, oy, 0.485, 0.485, 0.515, 0.515, z0, z1, "#c8ced6");
  ctx.fillStyle = ink("#e5484d");
  ctx.fillRect(ox - 1, oy + HALF_H - z1 - 2, 2, 2);
}

function drawSkyscraper(
  ctx: Ctx,
  ox: number,
  oy: number,
  color: number,
  shape: number
) {
  const [glass, frame] = SKYSCRAPERS[(color + shape) % SKYSCRAPERS.length];
  const shaft = 84 + (color % 2) * 10;
  const crown = shaft + 20 + (color % 3) * 4;
  groundShadow(ctx, ox, oy + HALF_H + 3, 25);

  // A wide base that every skyscraper stands on
  box(ctx, ox, oy, 0.1, 0.1, 0.9, 0.9, 0, 10, frame);
  windowBand(ctx, ox, oy, "left", 0.18, 0.82, 0.9, 2, 8, shade(glass, 0.8));
  windowBand(ctx, ox, oy, "right", 0.18, 0.82, 0.9, 2, 8, shade(glass, 0.8));

  if (shape === 1) {
    // Stone steps that get narrower toward the top
    const steps = [
      [0.16, 10, 52],
      [0.24, 52, 84],
      [0.32, 84, 106],
      [0.4, 106, 118],
    ];
    for (const [inset, from, to] of steps) {
      box(ctx, ox, oy, inset, inset, 1 - inset, 1 - inset, from, to, frame);
      floors(ctx, ox, oy, inset, 1 - inset, from, to, shade(glass, 0.9));
    }
    mast(ctx, ox, oy, 118, 134);
  } else if (shape === 2) {
    // A round tower of glass
    roundFloors(
      ctx,
      ox,
      oy,
      0.36,
      10,
      crown - 8,
      glass,
      shade(glass, 1.45),
      11
    );
    cylinder(ctx, ox, oy, 0.5, 0.5, 0.36, crown - 8, crown - 6, frame);
    cylinder(ctx, ox, oy, 0.5, 0.5, 0.2, crown - 6, crown, glass, frame);
    mast(ctx, ox, oy, crown, crown + 14);
  } else if (shape === 3) {
    // Twin towers side by side, with a bridge between them high up
    const tall = 108 + (color % 3) * 5;
    const short = tall - 12;
    const bridge = Math.round(short * 0.7);
    const lit = shade(glass, 1.35);
    box(ctx, ox, oy, 0.14, 0.3, 0.44, 0.7, 10, tall, shade(glass, 0.88), frame);
    slabFloors(ctx, ox, oy, 0.14, 0.3, 0.44, 0.7, 10, tall, lit);
    box(ctx, ox, oy, 0.22, 0.42, 0.36, 0.58, tall, tall + 3, "#8f98a3");
    box(ctx, ox, oy, 0.44, 0.42, 0.56, 0.58, bridge, bridge + 5, frame);
    windowBand(
      ctx,
      ox,
      oy,
      "left",
      0.45,
      0.55,
      0.58,
      bridge + 1,
      bridge + 4,
      lit
    );
    box(ctx, ox, oy, 0.56, 0.3, 0.86, 0.7, 10, short, glass, frame);
    slabFloors(ctx, ox, oy, 0.56, 0.3, 0.86, 0.7, 10, short, lit);
    box(ctx, ox, oy, 0.64, 0.42, 0.78, 0.58, short, short + 3, "#8f98a3");
  } else if (shape === 4) {
    // A tapering glass tower ending in a spire
    const top = 120 + (color % 3) * 4;
    const layers: [number, number, number][] = [
      [0.14, 10, 28],
      [0.2, 28, 46],
      [0.26, 46, 62],
      [0.32, 62, 76],
      [0.36, 76, 88],
      [0.4, 88, 98],
      [0.44, 98, 106],
      [0.46, 106, top],
    ];
    for (const [inset, from, to] of layers) {
      box(
        ctx,
        ox,
        oy,
        inset,
        inset,
        1 - inset,
        1 - inset,
        from,
        to,
        glass,
        frame
      );
      floors(ctx, ox, oy, inset, 1 - inset, from, to, shade(glass, 1.4));
    }
    mast(ctx, ox, oy, top, Math.min(148, top + 14));
  } else if (shape === 5) {
    // A tall shaft with a slanted wedge top
    const shaft = 96 + (color % 3) * 6;
    box(ctx, ox, oy, 0.2, 0.2, 0.8, 0.8, 10, shaft, glass, frame);
    floors(ctx, ox, oy, 0.2, 0.8, 10, shaft, shade(glass, 1.45));
    let z = shaft;
    for (let step = 0; step < 6; step++) {
      const inset = 0.22 + step * 0.03;
      const front = 0.8 - step * 0.08;
      const next = z + 4;
      box(
        ctx,
        ox,
        oy,
        inset,
        inset,
        0.8 - step * 0.02,
        front,
        z,
        next,
        shade(glass, 0.95 - step * 0.02),
        frame
      );
      z = next;
    }
    mast(ctx, ox, oy, z, Math.min(148, z + 10));
  } else if (shape === 6) {
    // A round tower with a narrow waist and a wide crown
    const mid = 104 + (color % 3) * 5;
    cylinder(ctx, ox, oy, 0.5, 0.5, 0.38, 10, 32, frame, frame);
    roundFloors(ctx, ox, oy, 0.38, 32, mid - 18, glass, shade(glass, 1.4), 10);
    cylinder(ctx, ox, oy, 0.5, 0.5, 0.24, mid - 18, mid - 8, glass, frame);
    roundFloors(
      ctx,
      ox,
      oy,
      0.38,
      mid - 8,
      mid + 8,
      glass,
      shade(glass, 1.4),
      9
    );
    cylinder(ctx, ox, oy, 0.5, 0.5, 0.42, mid + 8, mid + 12, frame);
    cylinder(ctx, ox, oy, 0.5, 0.5, 0.44, mid + 12, mid + 14, glass, frame);
    cylinder(ctx, ox, oy, 0.5, 0.5, 0.36, mid + 14, mid + 18, glass, frame);
    cylinder(ctx, ox, oy, 0.5, 0.5, 0.1, mid + 18, mid + 22, frame);
    mast(ctx, ox, oy, mid + 22, Math.min(148, mid + 32));
  } else if (shape === 7) {
    // An art-deco tower with a buttress at every corner
    const top = 100 + (color % 3) * 7;
    const buttress = (x0: number, y0: number) =>
      box(
        ctx,
        ox,
        oy,
        x0,
        y0,
        x0 + 0.08,
        y0 + 0.08,
        10,
        top - 18,
        shade(frame, 0.9),
        shade(frame, 1.05)
      );
    // The one at the back is behind the shaft
    buttress(0.18, 0.18);
    box(ctx, ox, oy, 0.26, 0.26, 0.74, 0.74, 10, top, glass, frame);
    floors(ctx, ox, oy, 0.26, 0.74, 10, top, shade(glass, 1.45));
    buttress(0.74, 0.18);
    buttress(0.18, 0.74);
    buttress(0.74, 0.74);
    const crown = top + 14;
    box(ctx, ox, oy, 0.3, 0.3, 0.7, 0.7, top, top + 5, frame);
    box(
      ctx,
      ox,
      oy,
      0.34,
      0.34,
      0.66,
      0.66,
      top + 5,
      top + 9,
      shade(frame, 0.92)
    );
    box(
      ctx,
      ox,
      oy,
      0.38,
      0.38,
      0.62,
      0.62,
      top + 9,
      crown,
      shade(frame, 0.85)
    );
    mast(ctx, ox, oy, crown, Math.min(148, crown + 16));
  } else if (shape === 8) {
    // A dark monolith with a light frame grid
    const top = 112 + (color % 3) * 6;
    const dark = shade(glass, 0.55);
    box(ctx, ox, oy, 0.16, 0.16, 0.84, 0.84, 10, top, dark, frame);
    floors(ctx, ox, oy, 0.16, 0.84, 10, top, shade(glass, 1.5));
    for (const edge of [0.18, 0.32, 0.46, 0.6, 0.74]) {
      windowBand(ctx, ox, oy, "left", edge, edge + 0.03, 0.84, 10, top, frame);
      windowBand(ctx, ox, oy, "right", edge, edge + 0.03, 0.84, 10, top, frame);
    }
    box(
      ctx,
      ox,
      oy,
      0.28,
      0.28,
      0.72,
      0.72,
      top,
      top + 6,
      dark,
      shade(frame, 0.95)
    );
    floors(ctx, ox, oy, 0.28, 0.72, top, top + 6, shade(glass, 1.55));
    mast(ctx, ox, oy, top + 6, Math.min(148, top + 22));
  } else {
    // A glass shaft, and a narrower crown with a mast on top
    box(ctx, ox, oy, 0.18, 0.18, 0.82, 0.82, 10, shaft, glass, frame);
    floors(ctx, ox, oy, 0.18, 0.82, 10, shaft, shade(glass, 1.45));
    for (const edge of [0.18, 0.5, 0.78]) {
      windowBand(
        ctx,
        ox,
        oy,
        "left",
        edge,
        edge + 0.04,
        0.82,
        10,
        shaft,
        frame
      );
      windowBand(
        ctx,
        ox,
        oy,
        "right",
        edge,
        edge + 0.04,
        0.82,
        10,
        shaft,
        frame
      );
    }
    box(ctx, ox, oy, 0.3, 0.3, 0.7, 0.7, shaft, crown, glass, frame);
    floors(ctx, ox, oy, 0.3, 0.7, shaft, crown, shade(glass, 1.45));
    box(ctx, ox, oy, 0.42, 0.42, 0.58, 0.58, crown, crown + 4, "#8f98a3");
    mast(ctx, ox, oy, crown + 4, crown + 18);
  }
}

const AWNINGS = ["#d9534f", "#3f8fbf", "#4a9d5b", "#e0a030"];

// A row of shops, with striped awnings over their windows
function drawShops(ctx: Ctx, ox: number, oy: number, color: number) {
  const wall = look.walls[(color + 2) % look.walls.length];
  const awning = AWNINGS[color % AWNINGS.length];
  groundShadow(ctx, ox, oy + HALF_H + 3, 22);
  box(ctx, ox, oy, 0.14, 0.14, 0.86, 0.86, 0, 14, wall, "#a9a498");
  box(
    ctx,
    ox,
    oy,
    0.14,
    0.14,
    0.86,
    0.86,
    14,
    15.5,
    shade(wall, 0.9),
    "#b9b4a8"
  );
  windowBand(ctx, ox, oy, "left", 0.2, 0.42, 0.86, 1.5, 7.5, GLASS);
  windowBand(ctx, ox, oy, "left", 0.46, 0.56, 0.86, 0, 7.5, "#6b4a2b");
  windowBand(ctx, ox, oy, "left", 0.6, 0.8, 0.86, 1.5, 7.5, GLASS);
  windowBand(ctx, ox, oy, "right", 0.2, 0.8, 0.86, 1.5, 7.5, GLASS);
  for (let stripe = 0; stripe < 8; stripe++) {
    const from = 0.14 + stripe * 0.09;
    const fill = stripe % 2 === 0 ? awning : "#f4f1ea";
    quad(
      ctx,
      ox,
      oy,
      [
        [from, 0.86, 11],
        [from + 0.09, 0.86, 11],
        [from + 0.09, 1, 8],
        [from, 1, 8],
      ],
      fill
    );
    quad(
      ctx,
      ox,
      oy,
      [
        [0.86, from, 11],
        [0.86, from + 0.09, 11],
        [1, from + 0.09, 8],
        [1, from, 8],
      ],
      shade(fill, 0.84)
    );
  }
  box(ctx, ox, oy, 0.5, 0.3, 0.74, 0.54, 15.5, 18.5, "#8f98a3");
}

// A small shop on a corner, with the flat of the shopkeeper over it: where
// a town's shops start out. `shape` is 0 for that one, and 1 for a kiosk
// with a sign on its roof.
function drawCornerShop(
  ctx: Ctx,
  ox: number,
  oy: number,
  color: number,
  shape: number
) {
  const wall = look.walls[(color + 1 + shape) % look.walls.length];
  const roof = look.roofs[(color + 2) % look.roofs.length];
  const awning = AWNINGS[color % AWNINGS.length];
  const cloth = "#f4f1ea";
  // A striped awning over the window in the left side of the shop
  const shade4 = (from: number, to: number, at: number, z: number) => {
    const wide = (to - from) / 4;
    for (let stripe = 0; stripe < 4; stripe++) {
      const x = from + stripe * wide;
      quad(
        ctx,
        ox,
        oy,
        [
          [x, at, z],
          [x + wide, at, z],
          [x + wide, at + 0.11, z - 2.5],
          [x, at + 0.11, z - 2.5],
        ],
        stripe % 2 === 0 ? awning : cloth
      );
    }
  };

  if (shape === 1) {
    groundShadow(ctx, ox, oy + HALF_H + 2, 15);
    box(ctx, ox, oy, 0.26, 0.3, 0.76, 0.72, 0, 9, wall, "#b9b4a8");
    windowBand(ctx, ox, oy, "left", 0.31, 0.52, 0.72, 2, 6.5, GLASS);
    windowBand(ctx, ox, oy, "left", 0.58, 0.69, 0.72, 0, 6.5, DOOR);
    windowBand(ctx, ox, oy, "right", 0.36, 0.66, 0.76, 2, 6.5, GLASS);
    box(ctx, ox, oy, 0.24, 0.28, 0.78, 0.74, 9, 10.5, shade(wall, 0.9));
    shade4(0.29, 0.54, 0.72, 8.5);
    // The sign stands on the roof, along the front
    box(ctx, ox, oy, 0.3, 0.66, 0.72, 0.7, 10.5, 15.5, awning);
    windowBand(ctx, ox, oy, "left", 0.34, 0.68, 0.7, 11.7, 14.3, cloth);
    // Crates of fruit by the door
    box(ctx, ox, oy, 0.72, 0.76, 0.8, 0.84, 0, 2, "#a67c52", "#d9534f");
    box(ctx, ox, oy, 0.62, 0.78, 0.7, 0.86, 0, 2, "#a67c52", "#e0a030");
    return;
  }

  groundShadow(ctx, ox, oy + HALF_H + 3, 17);
  box(ctx, ox, oy, 0.24, 0.24, 0.78, 0.78, 0, 16, wall);
  windowBand(ctx, ox, oy, "left", 0.29, 0.5, 0.78, 1.5, 6.5, GLASS);
  windowBand(ctx, ox, oy, "left", 0.57, 0.69, 0.78, 0, 6.5, DOOR);
  windowBand(ctx, ox, oy, "right", 0.3, 0.72, 0.78, 1.5, 6.5, GLASS);
  // Its name, in a band over the windows on both sides
  windowBand(ctx, ox, oy, "left", 0.24, 0.78, 0.78, 7.5, 9.5, awning);
  windowBand(ctx, ox, oy, "right", 0.24, 0.78, 0.78, 7.5, 9.5, awning);
  for (const from of [0.32, 0.58]) {
    windowBand(ctx, ox, oy, "left", from, from + 0.12, 0.78, 11, 14.5, GLASS);
    windowBand(ctx, ox, oy, "right", from, from + 0.12, 0.78, 11, 14.5, GLASS);
  }
  shade4(0.27, 0.52, 0.78, 7.5);
  houseHip(ctx, ox, oy, 0.2, 0.2, 0.82, 0.82, 16, 8, roof);
  chimney(ctx, ox, oy, 0.34, 0.56, 19, 25);
}

const MALLS = ["#e9e4d8", "#dfe3e6", "#e6d9c6", "#d5dadd"];

// Three floors of shops around a hall of glass at the corner, with the
// name of the place on the roof: what the shops of a big town turn into
function drawShoppingCentre(ctx: Ctx, ox: number, oy: number, color: number) {
  const wall = MALLS[color % MALLS.length];
  const accent = AWNINGS[color % AWNINGS.length];
  const frame = "#5f7f97";
  const [near, far] = [0.08, 0.92];
  const floor = 8;
  const top = 3 * floor;
  groundShadow(ctx, ox, oy + HALF_H + 3, 27);

  box(ctx, ox, oy, near, near, far, far, 0, top, wall, "#b9b4a8");
  for (let level = 0; level < 3; level++) {
    const z = level * floor;
    for (const side of ["left", "right"] as const) {
      windowBand(ctx, ox, oy, side, 0.13, 0.6, far, z + 1.5, z + 5.8, GLASS);
      // A band in the colors of the place over every floor
      windowBand(ctx, ox, oy, side, near, 0.64, far, z + 6.5, z + 7.7, accent);
    }
  }
  // The doors, under a canopy
  windowBand(ctx, ox, oy, "left", 0.27, 0.45, far, 0, 5.8, "#3c4650");
  quad(
    ctx,
    ox,
    oy,
    [
      [0.23, far, 7],
      [0.49, far, 7],
      [0.49, far + 0.1, 6],
      [0.23, far + 0.1, 6],
    ],
    accent
  );

  // On the roof: a parapet, a skylight over the hall inside, the name of
  // the place along the back, and what keeps the air cool
  box(
    ctx,
    ox,
    oy,
    near,
    near,
    far,
    near + 0.03,
    top,
    top + 1.5,
    shade(wall, 0.9)
  );
  box(
    ctx,
    ox,
    oy,
    near,
    near,
    near + 0.03,
    far,
    top,
    top + 1.5,
    shade(wall, 0.9)
  );
  box(ctx, ox, oy, 0.14, 0.13, 0.62, 0.17, top, top + 8, accent);
  windowBand(
    ctx,
    ox,
    oy,
    "left",
    0.18,
    0.58,
    0.17,
    top + 2,
    top + 6,
    "#f4f1ea"
  );
  gableRoof(ctx, ox, oy, 0.2, 0.3, 0.6, 0.48, top, 4, "#9cc3d8", wall);
  box(ctx, ox, oy, 0.2, 0.62, 0.34, 0.76, top, top + 3, "#8f98a3");
  box(ctx, ox, oy, 0.42, 0.62, 0.54, 0.74, top, top + 2.5, "#9aa3ad");

  // The hall at the corner is all glass, and a floor taller than the rest
  const [from, to] = [0.64, 0.96];
  const height = top + floor;
  box(ctx, ox, oy, from, from, to, to, 0, height, "#8db4cd", "#c9d6de");
  for (const side of ["left", "right"] as const) {
    for (let z = floor; z < height; z += floor) {
      windowBand(ctx, ox, oy, side, from, to, to, z - 0.5, z + 0.5, frame);
    }
    for (const at of [from + 0.1, from + 0.21]) {
      windowBand(ctx, ox, oy, side, at, at + 0.012, to, 0, height, frame);
    }
  }
  windowBand(
    ctx,
    ox,
    oy,
    "right",
    from + 0.08,
    from + 0.24,
    to,
    0,
    6,
    "#3c4650"
  );
  box(
    ctx,
    ox,
    oy,
    from - 0.02,
    from - 0.02,
    to + 0.02,
    to + 0.02,
    height,
    height + 1.5,
    frame
  );
}

// What churches are built of, and squares are paved with
const STONE = "#ddd5c2";
const SLATE = "#5f6b7a";
const STAINED_GLASS = "#4f74b3";
const BELFRY = "#4a4f57";
const CHURCH_DOOR = "#6b4a2b";
const PAVING = "#d8d2c4";

function drawChurch(ctx: Ctx, ox: number, oy: number) {
  const stone = STONE;
  const slate = SLATE;
  groundShadow(ctx, ox, oy + HALF_H + 3, 22);

  // The tower stands at the far end, with the nave in front of it
  box(ctx, ox, oy, 0.12, 0.34, 0.4, 0.66, 0, 32, stone);
  windowBand(ctx, ox, oy, "left", 0.22, 0.3, 0.66, 22, 28, "#4a4f57");
  quad(
    ctx,
    ox,
    oy,
    [
      [0.1, 0.68, 32],
      [0.42, 0.68, 32],
      [0.26, 0.5, 50],
    ],
    shade(slate, 0.9)
  );
  quad(
    ctx,
    ox,
    oy,
    [
      [0.42, 0.32, 32],
      [0.42, 0.68, 32],
      [0.26, 0.5, 50],
    ],
    shade(slate, 0.66)
  );

  box(ctx, ox, oy, 0.38, 0.28, 0.9, 0.72, 0, 13, stone);
  for (const from of [0.46, 0.6, 0.74]) {
    windowBand(
      ctx,
      ox,
      oy,
      "left",
      from,
      from + 0.07,
      0.72,
      3.5,
      10.5,
      "#4f74b3"
    );
  }
  windowBand(ctx, ox, oy, "right", 0.43, 0.57, 0.9, 0, 8, "#6b4a2b");
  gableRoof(ctx, ox, oy, 0.36, 0.25, 0.92, 0.75, 13, 11, slate, stone);
}

// A lawn with paths to a fountain, and trees around it
function drawPark(ctx: Ctx, ox: number, oy: number, variant: number) {
  flat(ctx, ox, oy, 0.05, 0.05, 0.95, 0.95, look.lawn);
  flat(ctx, ox, oy, 0.45, 0.05, 0.55, 0.95, "#e3d6ad");
  flat(ctx, ox, oy, 0.05, 0.45, 0.95, 0.55, "#e3d6ad");
  cylinder(ctx, ox, oy, 0.5, 0.5, 0.15, 0, 2.5, "#cfc9bb", "#74b6e6");
  cylinder(ctx, ox, oy, 0.5, 0.5, 0.03, 2.5, 6, "#cfc9bb", "#e9f4fb");
  drawTrees(
    ctx,
    ox,
    oy,
    createRng(31 + variant),
    5,
    1,
    (x, y) => Math.abs(x - 0.5) > 0.2 && Math.abs(y - 0.5) > 0.2
  );
}

// A church for a village: a nave under a steep roof, and a bell in a little
// tower over its door
function drawChapel(ctx: Ctx, ox: number, oy: number) {
  groundShadow(ctx, ox, oy + HALF_H + 2, 15);
  box(ctx, ox, oy, 0.3, 0.34, 0.78, 0.66, 0, 9, STONE);
  for (const from of [0.4, 0.56]) {
    windowBand(
      ctx,
      ox,
      oy,
      "left",
      from,
      from + 0.07,
      0.66,
      2.5,
      7.5,
      STAINED_GLASS
    );
  }
  windowBand(ctx, ox, oy, "right", 0.45, 0.55, 0.78, 0, 6.5, CHURCH_DOOR);
  gableRoof(ctx, ox, oy, 0.28, 0.31, 0.8, 0.69, 9, 9, SLATE, STONE);
  box(ctx, ox, oy, 0.66, 0.45, 0.76, 0.55, 15, 22, STONE);
  windowBand(ctx, ox, oy, "left", 0.69, 0.73, 0.55, 17.5, 21, BELFRY);
  windowBand(ctx, ox, oy, "right", 0.48, 0.52, 0.76, 17.5, 21, BELFRY);
  hipRoof(ctx, ox, oy, 0.64, 0.43, 0.78, 0.57, 22, 8, SLATE);
}

// A church for a city: a long nave with a transept and a spire where they
// cross, and two towers on either side of its door
function drawCathedral(ctx: Ctx, ox: number, oy: number) {
  groundShadow(ctx, ox, oy + HALF_H + 3, 30);

  box(ctx, ox, oy, 0.06, 0.3, 0.76, 0.7, 0, 24, STONE);
  for (const from of [0.11, 0.22, 0.54, 0.65]) {
    windowBand(
      ctx,
      ox,
      oy,
      "left",
      from,
      from + 0.06,
      0.7,
      6,
      19,
      STAINED_GLASS
    );
  }
  gableRoof(ctx, ox, oy, 0.04, 0.28, 0.76, 0.72, 24, 13, SLATE, STONE);

  box(ctx, ox, oy, 0.34, 0.7, 0.5, 0.84, 0, 24, STONE);
  windowBand(ctx, ox, oy, "left", 0.39, 0.45, 0.84, 6, 20, STAINED_GLASS);
  gableRoof(ctx, ox, oy, 0.33, 0.5, 0.51, 0.86, 24, 9, SLATE, STONE, false);
  box(ctx, ox, oy, 0.39, 0.47, 0.45, 0.53, 33, 40, SLATE);
  hipRoof(ctx, ox, oy, 0.38, 0.46, 0.46, 0.54, 40, 15, SLATE);

  // The front, from the far tower to the near one
  const tower = (y0: number) => {
    box(ctx, ox, oy, 0.74, y0, 0.94, y0 + 0.22, 0, 46, STONE);
    windowBand(ctx, ox, oy, "left", 0.8, 0.88, y0 + 0.22, 35, 43, BELFRY);
    windowBand(
      ctx,
      ox,
      oy,
      "right",
      y0 + 0.07,
      y0 + 0.15,
      0.94,
      35,
      43,
      BELFRY
    );
    windowBand(
      ctx,
      ox,
      oy,
      "right",
      y0 + 0.08,
      y0 + 0.14,
      0.94,
      14,
      24,
      STAINED_GLASS
    );
    windowBand(
      ctx,
      ox,
      oy,
      "right",
      y0 + 0.08,
      y0 + 0.14,
      0.94,
      0,
      6,
      CHURCH_DOOR
    );
    hipRoof(ctx, ox, oy, 0.72, y0 - 0.02, 0.96, y0 + 0.24, 46, 20, SLATE);
  };
  tower(0.2);
  box(ctx, ox, oy, 0.76, 0.42, 0.9, 0.58, 0, 34, STONE);
  windowBand(ctx, ox, oy, "right", 0.45, 0.55, 0.9, 0, 11, CHURCH_DOOR);
  windowBand(ctx, ox, oy, "right", 0.46, 0.54, 0.9, 18, 27, STAINED_GLASS);
  gableRoof(ctx, ox, oy, 0.76, 0.42, 0.9, 0.58, 34, 5, SLATE, STONE);
  tower(0.58);
}

// A shape on the ground with a wavy edge, like the shore of a pond
const SHORE = [
  1, 0.92, 1.05, 1.12, 0.96, 0.85, 0.98, 1.1, 1.02, 0.9, 0.84, 0.97, 1.08, 1,
  0.9, 1.04,
];
function pool(
  ctx: Ctx,
  ox: number,
  oy: number,
  cx: number,
  cy: number,
  radius: number,
  color: string,
  edge: readonly number[] = SHORE
) {
  quad(
    ctx,
    ox,
    oy,
    edge.map((reach, index) => {
      const angle = (index / edge.length) * Math.PI * 2;
      return [
        cx + Math.cos(angle) * radius * reach,
        cy + Math.sin(angle) * radius * reach,
        0,
      ];
    }),
    color
  );
}
const ROUND = Array.from({ length: 20 }, () => 1);

// A pond with reeds at the back, water lilies, and a jetty
function drawPond(ctx: Ctx, ox: number, oy: number, variant: number) {
  const water = shade(look.water, 1.12);
  flat(ctx, ox, oy, 0.05, 0.05, 0.95, 0.95, look.lawn);
  pool(ctx, ox, oy, 0.5, 0.52, 0.39, shade(look.sand, 0.96));
  pool(ctx, ox, oy, 0.5, 0.52, 0.355, water);
  pool(ctx, ox, oy, 0.45, 0.48, 0.17, shade(water, 1.1));
  for (const [x, y] of [
    [0.6, 0.62],
    [0.65, 0.57],
    [0.38, 0.66],
    [0.42, 0.7],
  ]) {
    flat(ctx, ox, oy, x, y, x + 0.045, y + 0.045, "#4f9a3f");
  }
  flat(ctx, ox, oy, 0.61, 0.63, 0.63, 0.65, "#f7d9e3");
  for (const [x, y] of [
    [0.22, 0.34],
    [0.26, 0.29],
    [0.3, 0.26],
    [0.19, 0.4],
  ]) {
    box(ctx, ox, oy, x, y, x + 0.014, y + 0.014, 0, 5, "#7f9a4a");
    box(ctx, ox, oy, x, y, x + 0.016, y + 0.016, 5, 7, "#6b4a2b");
  }
  box(ctx, ox, oy, 0.7, 0.48, 0.94, 0.55, 0, 1.2, "#8a6642", "#a67c52");
  // A tree or two on its banks, not the same ones at every pond
  const tree = (x: number, y: number, conifer: boolean, scale: number) => {
    const { px, py } = spot(ox, oy, x, y);
    const { kind, color } = conifer ? look.conifer : look.leafy;
    drawTree(ctx, px, py, kind, color, scale);
  };
  if (variant !== 1) {
    tree(0.15, 0.17, false, 0.95);
  }
  if (variant !== 0) {
    tree(0.84, 0.16, true, 0.85);
  }
  if (variant !== 2) {
    tree(0.16, 0.85, variant === 1, 0.8);
  }
}

// A square with a figure in bronze on a plinth, and flowers in its corners
function drawStatue(ctx: Ctx, ox: number, oy: number) {
  const bronze = "#4f8a78";
  flat(ctx, ox, oy, 0.05, 0.05, 0.95, 0.95, shade(PAVING, 0.9));
  flat(ctx, ox, oy, 0.09, 0.09, 0.91, 0.91, PAVING);
  const bed = (x: number, y: number, flowers: string) => {
    box(ctx, ox, oy, x, y, x + 0.2, y + 0.2, 0, 1.5, "#8a8478", "#4f9a3f");
    flat(ctx, ox, oy, x + 0.04, y + 0.04, x + 0.16, y + 0.16, flowers);
  };
  bed(0.14, 0.14, "#d9534f");
  bed(0.66, 0.14, "#e0a030");
  bed(0.14, 0.66, "#e0a030");
  groundShadow(ctx, ox, oy + HALF_H + 1, 9);
  box(ctx, ox, oy, 0.36, 0.36, 0.64, 0.64, 0, 2.5, shade(STONE, 0.92), STONE);
  box(ctx, ox, oy, 0.42, 0.42, 0.58, 0.58, 2.5, 12, shade(STONE, 0.96), STONE);
  windowBand(ctx, ox, oy, "right", 0.46, 0.54, 0.58, 5, 9.5, "#8a6f3a");
  windowBand(ctx, ox, oy, "left", 0.46, 0.54, 0.58, 5, 9.5, "#8a6f3a");
  // Standing, with one arm held up
  box(ctx, ox, oy, 0.465, 0.465, 0.535, 0.535, 12, 20, bronze);
  box(ctx, ox, oy, 0.455, 0.455, 0.545, 0.545, 20, 24, bronze);
  cylinder(ctx, ox, oy, 0.5, 0.5, 0.028, 24, 28.5, bronze);
  box(ctx, ox, oy, 0.545, 0.49, 0.565, 0.51, 22, 32, bronze);
  box(ctx, ox, oy, 0.54, 0.485, 0.57, 0.515, 32, 34, "#d9b44a");
  box(ctx, ox, oy, 0.42, 0.8, 0.58, 0.85, 0, 2.2, "#8a6642", "#a67c52");
  bed(0.66, 0.66, "#d9534f");
}

// A hall of pale stone behind a row of columns, up a few steps
function drawMuseum(ctx: Ctx, ox: number, oy: number) {
  const stone = "#e6dcc6";
  const copper = "#6f9a8d";
  groundShadow(ctx, ox, oy + HALF_H + 3, 28);
  box(ctx, ox, oy, 0.05, 0.12, 0.97, 0.88, 0, 1.5, shade(stone, 0.86), stone);
  box(ctx, ox, oy, 0.07, 0.14, 0.94, 0.86, 1.5, 3, shade(stone, 0.9), stone);
  box(ctx, ox, oy, 0.1, 0.18, 0.78, 0.82, 3, 19, stone);
  for (const from of [0.15, 0.29, 0.43, 0.57]) {
    windowBand(ctx, ox, oy, "left", from, from + 0.07, 0.82, 7, 16, "#4a5a6b");
  }
  windowBand(ctx, ox, oy, "right", 0.43, 0.57, 0.78, 3, 14, "#5a4630");
  // Banners for what is on show, on either side of the door
  windowBand(ctx, ox, oy, "right", 0.27, 0.32, 0.78, 8, 17, "#b23a2e");
  windowBand(ctx, ox, oy, "right", 0.68, 0.73, 0.78, 8, 17, "#2f6fa8");
  for (const y of [0.22, 0.36, 0.5, 0.64, 0.78]) {
    cylinder(ctx, ox, oy, 0.87, y, 0.024, 3, 19, shade(stone, 1.05));
  }
  box(ctx, ox, oy, 0.1, 0.16, 0.92, 0.84, 19, 22, stone, shade(stone, 1.04));
  gableRoof(ctx, ox, oy, 0.08, 0.14, 0.94, 0.86, 22, 10, copper, stone);
}

// An obelisk with a golden tip, in the middle of a round square
function drawMonument(ctx: Ctx, ox: number, oy: number) {
  const stone = "#e4dfd2";
  flat(ctx, ox, oy, 0.05, 0.05, 0.95, 0.95, look.lawn);
  flat(ctx, ox, oy, 0.45, 0.05, 0.55, 0.95, PAVING);
  flat(ctx, ox, oy, 0.05, 0.45, 0.95, 0.55, PAVING);
  pool(ctx, ox, oy, 0.5, 0.5, 0.38, shade(PAVING, 0.9), ROUND);
  pool(ctx, ox, oy, 0.5, 0.5, 0.34, PAVING, ROUND);
  const cypress = (x: number, y: number) => {
    const { px, py } = spot(ox, oy, x, y);
    drawTree(ctx, px, py, look.conifer.kind, look.conifer.color, 0.8);
  };
  cypress(0.17, 0.17);
  cypress(0.83, 0.17);
  cypress(0.17, 0.83);
  groundShadow(ctx, ox, oy + HALF_H + 1, 10);
  box(ctx, ox, oy, 0.34, 0.34, 0.66, 0.66, 0, 2.5, shade(stone, 0.9), stone);
  box(ctx, ox, oy, 0.4, 0.4, 0.6, 0.6, 2.5, 5, shade(stone, 0.93), stone);
  box(ctx, ox, oy, 0.44, 0.44, 0.56, 0.56, 5, 13, shade(stone, 0.96), stone);
  windowBand(ctx, ox, oy, "right", 0.47, 0.53, 0.56, 7, 11, "#8a6f3a");
  windowBand(ctx, ox, oy, "left", 0.47, 0.53, 0.56, 7, 11, "#8a6f3a");
  // The shaft is narrower at the top than at the bottom
  const wide = 0.042;
  const narrow = 0.022;
  quad(
    ctx,
    ox,
    oy,
    [
      [0.5 - wide, 0.5 + wide, 13],
      [0.5 + wide, 0.5 + wide, 13],
      [0.5 + narrow, 0.5 + narrow, 46],
      [0.5 - narrow, 0.5 + narrow, 46],
    ],
    stone
  );
  quad(
    ctx,
    ox,
    oy,
    [
      [0.5 + wide, 0.5 - wide, 13],
      [0.5 + wide, 0.5 + wide, 13],
      [0.5 + narrow, 0.5 + narrow, 46],
      [0.5 + narrow, 0.5 - narrow, 46],
    ],
    shade(stone, 0.8)
  );
  hipRoof(
    ctx,
    ox,
    oy,
    0.5 - narrow,
    0.5 - narrow,
    0.5 + narrow,
    0.5 + narrow,
    46,
    6,
    "#d9b44a"
  );
  cypress(0.83, 0.83);
}

// Three floors with red walls, each under a roof of its own that is wider
// than it is, and a golden spire on top
function drawTemple(ctx: Ctx, ox: number, oy: number) {
  const walls = "#b8402f";
  const tiles = "#3d4f52";
  const gold = "#d9b44a";
  const paper = "#f1e3b5";
  groundShadow(ctx, ox, oy + HALF_H + 3, 27);
  box(ctx, ox, oy, 0.12, 0.12, 0.88, 0.88, 0, 3, shade(STONE, 0.88), STONE);
  box(ctx, ox, oy, 0.88, 0.42, 0.95, 0.58, 0, 1.5, shade(STONE, 0.88), STONE);

  box(ctx, ox, oy, 0.24, 0.24, 0.76, 0.76, 3, 12, walls);
  for (const from of [0.31, 0.6]) {
    windowBand(ctx, ox, oy, "left", from, from + 0.09, 0.76, 6, 10, paper);
  }
  windowBand(ctx, ox, oy, "right", 0.43, 0.57, 0.76, 3, 10.5, "#4a2219");
  box(ctx, ox, oy, 0.14, 0.14, 0.86, 0.86, 12, 13, gold);
  hipRoof(ctx, ox, oy, 0.13, 0.13, 0.87, 0.87, 13, 7, tiles);

  box(ctx, ox, oy, 0.33, 0.33, 0.67, 0.67, 15, 23, walls);
  windowBand(ctx, ox, oy, "left", 0.45, 0.55, 0.67, 17.5, 21, paper);
  windowBand(ctx, ox, oy, "right", 0.45, 0.55, 0.67, 17.5, 21, paper);
  box(ctx, ox, oy, 0.24, 0.24, 0.76, 0.76, 23, 24, gold);
  hipRoof(ctx, ox, oy, 0.23, 0.23, 0.77, 0.77, 24, 6, tiles);

  box(ctx, ox, oy, 0.4, 0.4, 0.6, 0.6, 26, 33, walls);
  windowBand(ctx, ox, oy, "left", 0.46, 0.54, 0.6, 28, 31, paper);
  windowBand(ctx, ox, oy, "right", 0.46, 0.54, 0.6, 28, 31, paper);
  box(ctx, ox, oy, 0.31, 0.31, 0.69, 0.69, 33, 34, gold);
  hipRoof(ctx, ox, oy, 0.3, 0.3, 0.7, 0.7, 34, 9, tiles);
  box(ctx, ox, oy, 0.49, 0.49, 0.51, 0.51, 41, 49, gold);
}

// A mast with a bank of lamps on top. The bank stands across the stadium,
// and its lamps shine along x: toward the camera, where they show, or away
// from it, where the back of the bank does.
function floodlight(
  ctx: Ctx,
  ox: number,
  oy: number,
  x: number,
  y: number,
  towardCamera: boolean
) {
  const housing = "#565c64";
  const [wide, thin] = [0.1, 0.022];
  const [z0, z1] = [35, 43];
  box(ctx, ox, oy, x - 0.04, y - 0.04, x + 0.04, y + 0.04, 0, 2, "#a9a59a");
  box(
    ctx,
    ox,
    oy,
    x - 0.014,
    y - 0.014,
    x + 0.014,
    y + 0.014,
    2,
    z0,
    "#7b8189"
  );
  box(ctx, ox, oy, x - thin, y - wide, x + thin, y + wide, z0, z1, housing);
  if (!towardCamera) {
    return;
  }
  windowBand(
    ctx,
    ox,
    oy,
    "right",
    y - wide + 0.02,
    y + wide - 0.02,
    x + thin,
    z0 + 1.5,
    z1 - 1.5,
    "#fbf6d8"
  );
}

// Stands on all four sides of a pitch. The two at the back are tall, with
// seats that come down to the pitch, and the two at the front are low, so
// the pitch shows from where the map is looked at.
function drawStadium(ctx: Ctx, ox: number, oy: number) {
  const concrete = "#d5d1c7";
  const chalk = "#eef5ea";
  const red = "#c8504b";
  const white = "#e9e5db";
  // Where the stands start and end, and where the seats do: there is a
  // walk along the top of them. Then how high the back row and the front
  // row are.
  const [edge, end] = [0.14, 1.86];
  const [top, foot] = [0.19, 0.47];
  const [high, low] = [21, 3];
  // The lights on the left shine to the right and the other way around
  const [left, right] = [0.07, 1.93];
  const [far, near] = [0.11, 1.89];

  ground(ctx, ox, oy, "#b9b5aa");
  floodlight(ctx, ox, oy, left, far, true);

  // The two stands at the back meet in the far corner. First what they
  // stand on, then the seats, in three blocks of which the middle one is
  // white.
  box(ctx, ox, oy, edge, edge, end, top, 0, high + 2, concrete);
  box(ctx, ox, oy, edge, top, top, end, 0, high + 2, concrete);
  box(ctx, ox, oy, top, top, end, foot, 0, low, concrete);
  box(ctx, ox, oy, top, foot, foot, end, 0, low, concrete);
  [red, white, red].forEach((color, block) => {
    const [d0, d1] = [block, block + 1].map(
      (at) => top + ((foot - top) * at) / 3
    );
    const [z0, z1] = [block, block + 1].map(
      (at) => high - ((high - low) * at) / 3
    );
    quad(
      ctx,
      ox,
      oy,
      [
        [d0, d0, z0],
        [end, d0, z0],
        [end, d1, z1],
        [d1, d1, z1],
      ],
      color
    );
    quad(
      ctx,
      ox,
      oy,
      [
        [d0, d0, z0],
        [d0, end, z0],
        [d1, end, z1],
        [d1, d1, z1],
      ],
      shade(color, 0.86)
    );
  });
  // The ends of them, which the seats slope down along
  quad(
    ctx,
    ox,
    oy,
    [
      [end, top, 0],
      [end, top, high],
      [end, foot, low],
      [end, foot, 0],
    ],
    shade(concrete, 0.75)
  );
  quad(
    ctx,
    ox,
    oy,
    [
      [top, end, 0],
      [top, end, high],
      [foot, end, low],
      [foot, end, 0],
    ],
    shade(concrete, 0.9)
  );
  // The scoreboard, over the top row
  box(ctx, ox, oy, 0.8, edge, 1.2, top, high + 2, high + 10, "#3b4047");
  windowBand(
    ctx,
    ox,
    oy,
    "left",
    0.85,
    1.15,
    top,
    high + 4,
    high + 8,
    "#f1c84b"
  );
  floodlight(ctx, ox, oy, right, far, false);
  floodlight(ctx, ox, oy, left, near, true);

  // A running track around the pitch. What is on the pitch is as broad as
  // the parts of other buildings: mown stripes, the halfway line and two
  // goals. Lines as thin as the chalk on a real pitch blur at this size.
  flat(ctx, ox, oy, foot, foot, 2 - foot, 2 - foot, "#c98a6b");
  const [from, to] = [0.56, 1.44];
  const stripe = (to - from) / 5;
  flat(ctx, ox, oy, from, from, to, to, "#52a045");
  for (const index of [0, 2, 4]) {
    const at = from + index * stripe;
    flat(ctx, ox, oy, at, from, at + stripe, to, "#69b95a");
  }
  const line = 0.045;
  flat(ctx, ox, oy, 1 - line / 2, from, 1 + line / 2, to, chalk);
  for (const goal of [from, to]) {
    box(ctx, ox, oy, goal - 0.02, 0.92, goal + 0.02, 1.08, 0, 3, "#f7f7f2");
  }

  // The two stands at the front: two low steps of seats, seen from behind
  const steps = [
    { inner: 2 - foot, outer: 1.7, height: 3, color: white },
    { inner: 1.7, outer: end, height: 7, color: red },
  ];
  for (const { inner, outer, height, color } of steps) {
    box(ctx, ox, oy, inner, foot, outer, outer, 0, height, concrete, color);
    box(ctx, ox, oy, foot, inner, inner, outer, 0, height, concrete, color);
  }
  // The way in, on both sides of the front corner
  windowBand(ctx, ox, oy, "left", 0.93, 1.07, end, 0, 5.5, "#4a4f57");
  windowBand(ctx, ox, oy, "right", 0.93, 1.07, end, 0, 5.5, "#3f444b");
  floodlight(ctx, ox, oy, right, near, false);
}

function ground(ctx: Ctx, ox: number, oy: number, color: string) {
  quad(
    ctx,
    ox,
    oy,
    [
      [0.04, 0.04, 0],
      [1.96, 0.04, 0],
      [1.96, 1.96, 0],
      [0.04, 1.96, 0],
    ],
    color
  );
}

function flat(
  ctx: Ctx,
  ox: number,
  oy: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: string
) {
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

// A heap of something loose, like coal or sand: a cone, lit from the left.
// `bulge` rounds it, from the straight sides of a heap at 0 to a hill at 1.
function mound(
  ctx: Ctx,
  ox: number,
  oy: number,
  cx: number,
  cy: number,
  radius: number,
  height: number,
  color: string,
  bulge = 0.25
) {
  const around: Point3[] = [[cx, cy, height]];
  for (let step = 0; step < 12; step++) {
    const angle = (step * Math.PI) / 6;
    around.push([
      cx + radius * Math.cos(angle),
      cy + radius * Math.sin(angle),
      0,
    ]);
  }
  cast(ox, oy, around, true);

  const px = ox + (cx - cy) * HALF_W;
  const py = oy + (cx + cy) * HALF_H;
  const rx = radius * Math.SQRT2 * HALF_W;
  const ry = radius * Math.SQRT2 * HALF_H;
  const top = py - height;
  // How far out and up a side of the heap is pulled, halfway up
  const out = 0.5 - 0.25 * bulge;
  const up = height * (0.5 + 0.45 * bulge);
  ctx.beginPath();
  ctx.moveTo(px - rx, py);
  ctx.quadraticCurveTo(px - rx * out, py - up, px, top);
  ctx.quadraticCurveTo(px + rx * out, py - up, px + rx, py);
  ctx.ellipse(px, py, rx, ry, 0, 0, Math.PI);
  ctx.closePath();
  ctx.fillStyle = ink(color);
  ctx.fill();
  outline(ctx);

  // The side away from the light, from the top down to the front of the foot
  const front = Math.PI * 0.36;
  const footX = px + rx * Math.cos(front);
  const footY = py + ry * Math.sin(front);
  ctx.beginPath();
  ctx.moveTo(px, top);
  ctx.quadraticCurveTo(px + rx * out, py - up, px + rx, py);
  ctx.ellipse(px, py, rx, ry, 0, 0, front);
  ctx.quadraticCurveTo(
    px + (footX - px) * (1 - out),
    footY - up * 0.94,
    px,
    top
  );
  ctx.closePath();
  ctx.fillStyle = ink(shade(color, 0.72));
  ctx.fill();

  // And where it catches the most of it
  ctx.beginPath();
  ctx.moveTo(px - rx * 0.06, top + height * 0.12);
  ctx.quadraticCurveTo(
    px - rx * (out + 0.12),
    py - up * 0.86,
    px - rx * 0.8,
    py + ry * 0.36
  );
  ctx.lineTo(px - rx * 0.44, py + ry * 0.7);
  ctx.quadraticCurveTo(
    px - rx * (out - 0.14),
    py - up * 0.8,
    px - rx * 0.06,
    top + height * 0.12
  );
  ctx.closePath();
  ctx.fillStyle = ink(shade(color, 1.16));
  ctx.fill();
}

// A tower of bars, like an oil derrick or the headframe of a mine: four
// legs that lean in from a square of `base` tiles from its middle to its
// corners' sides, at `z0`, to one of `top` at `z1`
function lattice(
  ctx: Ctx,
  ox: number,
  oy: number,
  cx: number,
  cy: number,
  base: number,
  top: number,
  z0: number,
  z1: number,
  color: string
) {
  if (z0 === 0) {
    const { px, py } = spot(ox, oy, cx, cy);
    groundShadow(ctx, px, py, base * 3 * HALF_W);
  }
  const SIGNS = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ];
  // A corner of the tower, `level` of the way up: the one at the back
  // first, and on around
  const corner = (index: number, level: number): Point3 => {
    const half = base + (top - base) * level;
    const [x, y] = SIGNS[index];
    return [cx + x * half, cy + y * half, z0 + (z1 - z0) * level];
  };
  const levels = [0, 0.3, 0.55, 0.76, 0.92];
  const back = shade(color, 1.45);
  // The two sides at the back, then the two that face the camera
  for (const [from, to, tone] of [
    [0, 1, back],
    [3, 0, back],
    [1, 2, color],
    [2, 3, color],
  ] as const) {
    for (let step = 1; step < levels.length; step++) {
      const [low, high] = [levels[step - 1], levels[step]];
      strut(ctx, ox, oy, corner(from, high), corner(to, high), 0.8, tone);
      // The braces lean one way, then the other
      const [foot, head] = step % 2 === 1 ? [from, to] : [to, from];
      strut(ctx, ox, oy, corner(foot, low), corner(head, high), 0.7, tone);
    }
  }
  for (const index of [0, 1, 3, 2]) {
    strut(
      ctx,
      ox,
      oy,
      corner(index, 0),
      corner(index, 1),
      1.3,
      index === 0 ? back : color
    );
  }
  const cap = top + 0.015;
  box(ctx, ox, oy, cx - cap, cy - cap, cx + cap, cy + cap, z1, z1 + 2.5, color);
}

// A wheel that stands upright with its middle `z` pixels above (x, y),
// `radius` pixels across, and turns on an axle along y, or along x
function wheel(
  ctx: Ctx,
  ox: number,
  oy: number,
  x: number,
  y: number,
  z: number,
  radius: number,
  axleAlongX: boolean,
  fill: string | null,
  rim: string | null
) {
  const reach = radius / TILE_RISE;
  const around: Point3[] = [];
  for (let step = 0; step < 24; step++) {
    const angle = (step * Math.PI) / 12;
    const out = reach * Math.cos(angle);
    around.push([
      x + (axleAlongX ? 0 : out),
      y + (axleAlongX ? out : 0),
      z + radius * Math.sin(angle),
    ]);
  }
  cast(ox, oy, around);
  ctx.beginPath();
  around.forEach(([ax, ay, az], index) => {
    const px = ox + (ax - ay) * HALF_W;
    const py = oy + (ax + ay) * HALF_H - az;
    if (index === 0) {
      ctx.moveTo(px, py);
    } else {
      ctx.lineTo(px, py);
    }
  });
  ctx.closePath();
  if (fill) {
    ctx.fillStyle = ink(fill);
    ctx.fill();
    outline(ctx);
  }
  if (rim) {
    ctx.strokeStyle = ink(rim);
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }
}

// Where a point on the ground of a sprite is in its picture
function spot(ox: number, oy: number, x: number, y: number) {
  return { px: ox + (x - y) * HALF_W, py: oy + (x + y) * HALF_H };
}

function oval(
  ctx: Ctx,
  x: number,
  y: number,
  rx: number,
  ry: number,
  color: string
) {
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  ctx.fillStyle = ink(color);
  ctx.fill();
}

// A round building of snow or ice, built of rows of blocks
function dome(
  ctx: Ctx,
  ox: number,
  oy: number,
  cx: number,
  cy: number,
  radius: number,
  height: number,
  color: string
) {
  const { px, py } = spot(ox, oy, cx, cy);
  const rx = radius * Math.SQRT2 * HALF_W;
  const ry = radius * Math.SQRT2 * HALF_H;
  upright(ctx, px, py, (ctx) => {
    ctx.beginPath();
    ctx.ellipse(px, py, rx, height, 0, Math.PI, 0);
    ctx.ellipse(px, py, rx, ry, 0, 0, Math.PI);
    ctx.closePath();
    ctx.fillStyle = ink(color);
    ctx.fill();
    outline(ctx);
    ctx.strokeStyle = ink(shade(color, 0.82));
    ctx.lineWidth = 0.7;
    for (const level of [0.3, 0.58, 0.8]) {
      const narrow = Math.sqrt(1 - level * level);
      ctx.beginPath();
      ctx.ellipse(
        px,
        py - height * level,
        rx * narrow,
        ry * narrow,
        0,
        0,
        Math.PI
      );
      ctx.stroke();
    }
    // The way in, at the front
    ctx.beginPath();
    ctx.ellipse(
      px + rx * 0.25,
      py + ry * 0.8,
      rx * 0.2,
      height * 0.34,
      0,
      Math.PI,
      0
    );
    ctx.closePath();
    ctx.fillStyle = ink("#35576f");
    ctx.fill();
  });
}

// A chimney that is wide at the bottom and narrow at the top
function cone(
  ctx: Ctx,
  ox: number,
  oy: number,
  cx: number,
  cy: number,
  radius: number,
  height: number,
  color: string
) {
  const { px, py } = spot(ox, oy, cx, cy);
  const rx = radius * Math.SQRT2 * HALF_W;
  const ry = radius * Math.SQRT2 * HALF_H;
  const top = rx * 0.3;
  upright(ctx, px, py, (ctx) => {
    ctx.beginPath();
    ctx.moveTo(px - rx, py);
    ctx.quadraticCurveTo(
      px - rx * 0.6,
      py - height * 0.6,
      px - top,
      py - height
    );
    ctx.lineTo(px + top, py - height);
    ctx.quadraticCurveTo(px + rx * 0.6, py - height * 0.6, px + rx, py);
    ctx.ellipse(px, py, rx, ry, 0, 0, Math.PI);
    ctx.closePath();
    ctx.fillStyle = ink(color);
    ctx.fill();
    outline(ctx);
    // The side away from the light
    ctx.beginPath();
    ctx.moveTo(px + top, py - height);
    ctx.quadraticCurveTo(px + rx * 0.6, py - height * 0.6, px + rx, py);
    ctx.ellipse(px, py, rx, ry, 0, 0, Math.PI / 2);
    ctx.lineTo(px, py - height);
    ctx.closePath();
    ctx.fillStyle = ink(shade(color, 0.8));
    ctx.fill();
    oval(ctx, px, py - height, top, top / 2, shade(color, 0.45));
  });
}

// A cut stone, standing on its point
function gem(ctx: Ctx, x: number, y: number, size: number, color: string) {
  const half = size * 0.62;
  const waist = y - size * 1.25;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x - half, waist);
  ctx.lineTo(x - half * 0.55, waist - size * 0.45);
  ctx.lineTo(x + half * 0.55, waist - size * 0.45);
  ctx.lineTo(x + half, waist);
  ctx.closePath();
  ctx.fillStyle = ink(color);
  ctx.fill();
  outline(ctx);
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x - half, waist);
  ctx.lineTo(x - half * 0.55, waist - size * 0.45);
  ctx.lineTo(x, waist - size * 0.45);
  ctx.lineTo(x - half * 0.2, waist);
  ctx.closePath();
  ctx.fillStyle = ink(shade(color, 1.45));
  ctx.fill();
}

// A few things hanging from a bar between two posts, along the x axis
function rack(
  ctx: Ctx,
  ox: number,
  oy: number,
  x0: number,
  x1: number,
  y: number,
  height: number,
  hung: (x: number, y: number) => void
) {
  const from = spot(ox, oy, x0, y);
  const to = spot(ox, oy, x1, y);
  ctx.strokeStyle = ink("#6b4a2b");
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(from.px, from.py);
  ctx.lineTo(from.px, from.py - height);
  ctx.lineTo(to.px, to.py - height);
  ctx.lineTo(to.px, to.py);
  ctx.stroke();
  for (const along of [0.2, 0.4, 0.6, 0.8]) {
    hung(
      from.px + (to.px - from.px) * along,
      from.py + (to.py - from.py) * along - height
    );
  }
}

const SNOW = "#f4f8fb";
const ICE = "#bfe6f2";
const ICE_TOP = "#e3f5fb";

const INDUSTRY_ARTISTS: Record<
  IndustryType,
  (ctx: Ctx, ox: number, oy: number, rng: Rng) => void
> = {
  coal_mine(ctx, ox, oy) {
    ground(ctx, ox, oy, "#7a7163");
    // The winding house, and on its roof the headframe over the shaft, with
    // the wheel that the rope runs over
    box(ctx, ox, oy, 0.26, 0.3, 0.86, 0.76, 0, 11, "#a59e93", "#80848a");
    windowBand(ctx, ox, oy, "left", 0.33, 0.5, 0.76, 4, 8, GLASS);
    windowBand(ctx, ox, oy, "left", 0.6, 0.74, 0.76, 0, 7, DOOR);
    windowBand(ctx, ox, oy, "right", 0.38, 0.68, 0.86, 4, 8, GLASS);
    lattice(ctx, ox, oy, 0.5, 0.53, 0.16, 0.07, 11, 34, "#3f4349");
    wheel(ctx, ox, oy, 0.5, 0.53, 40.5, 4, false, null, "#2b2d31");
    // A belt carries the coal from the shaft up onto the heap
    strut(ctx, ox, oy, [1, 0.56, 0], [1, 0.56, 8.5], 1.2, "#55595f");
    mound(ctx, ox, oy, 1.46, 0.6, 0.36, 15, "#2e2e32");
    quad(
      ctx,
      ox,
      oy,
      [
        [0.86, 0.5, 6],
        [1.42, 0.5, 16.5],
        [1.42, 0.62, 16.5],
        [0.86, 0.62, 6],
      ],
      "#55595f"
    );
    box(ctx, ox, oy, 0.3, 1.15, 1, 1.7, 0, 9, "#a8744c");
    windowBand(ctx, ox, oy, "left", 0.4, 0.62, 1.7, 0, 6.5, "#5d3f28");
    windowBand(ctx, ox, oy, "left", 0.74, 0.9, 1.7, 3.5, 6.5, GLASS);
    windowBand(ctx, ox, oy, "right", 1.3, 1.52, 1, 3.5, 6.5, GLASS);
    gableRoof(ctx, ox, oy, 0.26, 1.11, 1.04, 1.74, 9, 6, "#5c5f66", "#a8744c");
    // A tub of coal on its way out
    flat(ctx, ox, oy, 1.12, 1.02, 1.18, 1.9, "#5f584d");
    box(ctx, ox, oy, 1.07, 1.2, 1.23, 1.42, 1, 5, "#7d8187", "#2e2e32");
    mound(ctx, ox, oy, 1.56, 1.5, 0.28, 11, "#2e2e32");
  },

  power_station(ctx, ox, oy) {
    ground(ctx, ox, oy, "#a3a39e");
    for (const x of [0.45, 0.95]) {
      cylinder(ctx, ox, oy, x, 0.42, 0.12, 0, 40, "#c2b9ae");
      cylinder(ctx, ox, oy, x, 0.42, 0.12, 40, 44, "#c8553d");
      cylinder(ctx, ox, oy, x, 0.42, 0.12, 44, 48, "#c2b9ae", "#4a4a4a");
    }
    cone(ctx, ox, oy, 1.52, 0.52, 0.32, 30, "#dcd8cf");
    // The turbine hall
    box(ctx, ox, oy, 0.2, 0.9, 1.2, 1.8, 0, 22, "#cdc8be", "#aeb3b8");
    for (const z of [5, 13]) {
      windowBand(ctx, ox, oy, "left", 0.3, 1.1, 1.8, z, z + 4.5, GLASS);
      windowBand(ctx, ox, oy, "right", 1, 1.7, 1.2, z, z + 4.5, GLASS);
    }
    for (const x of [0.38, 0.68, 0.98]) {
      box(ctx, ox, oy, x, 1.24, x + 0.14, 1.46, 22, 25, "#8f959b", "#6f757c");
    }
    box(ctx, ox, oy, 1.2, 1.1, 1.8, 1.8, 0, 13, "#b8b2a8", "#9da2a7");
    windowBand(ctx, ox, oy, "left", 1.3, 1.46, 1.8, 0, 7, "#55595f");
    windowBand(ctx, ox, oy, "left", 1.54, 1.72, 1.8, 5, 9, GLASS);
    windowBand(ctx, ox, oy, "right", 1.2, 1.7, 1.8, 5, 9, GLASS);
    // Where the power leaves
    box(ctx, ox, oy, 1.3, 0.92, 1.44, 1.04, 0, 5, "#6f757c", "#8d9399");
    box(ctx, ox, oy, 1.56, 0.92, 1.7, 1.04, 0, 5, "#6f757c", "#8d9399");
  },

  forest(ctx, ox, oy, rng) {
    ground(ctx, ox, oy, shade(look.wooded, 0.9));
    drawTrees(ctx, ox, oy, rng, 16, 2, (x, y) => x < 1.1 || y < 1.1);
    // Trunks that were felled, stacked by the forester's hut
    box(ctx, ox, oy, 1.2, 1.5, 1.28, 1.86, 0, 2.2, "#7a5230", "#b98a58");
    box(ctx, ox, oy, 1.12, 1.5, 1.2, 1.86, 0, 2.2, "#6f4a2b", "#ad7f4f");
    box(ctx, ox, oy, 1.16, 1.5, 1.24, 1.86, 2.2, 4.4, "#7a5230", "#b98a58");
    box(ctx, ox, oy, 1.36, 1.3, 1.82, 1.72, 0, 7, "#9a6a3e");
    windowBand(ctx, ox, oy, "left", 1.44, 1.56, 1.72, 0, 5.5, "#4f331d");
    windowBand(ctx, ox, oy, "left", 1.64, 1.76, 1.72, 2.5, 5, GLASS);
    gableRoof(ctx, ox, oy, 1.32, 1.26, 1.86, 1.76, 7, 6, "#5b3d24", "#9a6a3e");
  },

  sawmill(ctx, ox, oy) {
    ground(ctx, ox, oy, "#b9a27c");
    box(ctx, ox, oy, 0.25, 0.3, 1.75, 1, 0, 12, "#bb8754");
    // Open at the front, where the trunks go in
    windowBand(ctx, ox, oy, "left", 0.4, 1.0, 1, 0, 8, "#5d3f28");
    windowBand(ctx, ox, oy, "left", 1.16, 1.36, 1, 4, 8, GLASS);
    windowBand(ctx, ox, oy, "left", 1.46, 1.66, 1, 4, 8, GLASS);
    windowBand(ctx, ox, oy, "right", 0.42, 0.62, 1.75, 4, 8, GLASS);
    windowBand(ctx, ox, oy, "right", 0.72, 0.92, 1.75, 4, 8, GLASS);
    gableRoof(ctx, ox, oy, 0.2, 0.25, 1.8, 1.05, 12, 9, "#7a4b2a", "#bb8754");
    cylinder(ctx, ox, oy, 1.5, 0.48, 0.06, 14, 26, "#6f6f73", "#3c3c3f");
    // Trunks, and the planks that were sawn from them
    for (const [y, tone] of [
      [1.22, "#8a5a33"],
      [1.34, "#7a4f2c"],
      [1.46, "#8a5a33"],
    ] as const) {
      box(ctx, ox, oy, 0.22, y, 0.98, y + 0.1, 0, 3, tone, "#b98a58");
    }
    box(ctx, ox, oy, 0.22, 1.28, 0.98, 1.38, 3, 6, "#7a4f2c", "#ad7f4f");
    box(ctx, ox, oy, 0.22, 1.4, 0.98, 1.5, 3, 6, "#8a5a33", "#b98a58");
    box(ctx, ox, oy, 0.3, 1.66, 0.9, 1.84, 0, 4, "#d9b77c", "#ecd09a");
    mound(ctx, ox, oy, 1.22, 1.3, 0.15, 6, "#d9bd8a");
    box(ctx, ox, oy, 1.4, 1.34, 1.82, 1.76, 0, 9, "#dccdaa", "#8a6a4c");
    windowBand(ctx, ox, oy, "left", 1.48, 1.6, 1.76, 0, 6, DOOR);
    windowBand(ctx, ox, oy, "left", 1.66, 1.78, 1.76, 3, 6.5, GLASS);
  },

  farm(ctx, ox, oy) {
    ground(ctx, ox, oy, "#9cc25c");
    flat(ctx, ox, oy, 1.1, 0.12, 1.88, 0.9, "#d8bf58");
    flat(ctx, ox, oy, 0.12, 1.1, 0.9, 1.88, "#c7a546");
    for (let row = 0; row < 5; row++) {
      const offset = 0.2 + row * 0.15;
      flat(
        ctx,
        ox,
        oy,
        1.1 + offset - 0.1,
        0.14,
        1.1 + offset - 0.06,
        0.88,
        "#bfa443"
      );
      flat(
        ctx,
        ox,
        oy,
        0.14,
        1.1 + offset - 0.1,
        0.88,
        1.1 + offset - 0.06,
        "#ad8d38"
      );
    }
    // The barn, with its doors and the hatch of the hayloft over them
    box(ctx, ox, oy, 0.25, 0.25, 0.95, 0.8, 0, 11, "#b5412f");
    windowBand(ctx, ox, oy, "left", 0.46, 0.74, 0.8, 0, 7, "#f1e7d6");
    windowBand(ctx, ox, oy, "left", 0.5, 0.7, 0.8, 0, 6, "#7a2c20");
    windowBand(ctx, ox, oy, "left", 0.54, 0.66, 0.8, 8, 10.5, "#f1e7d6");
    windowBand(ctx, ox, oy, "right", 0.36, 0.48, 0.95, 4, 7.5, "#f1e7d6");
    windowBand(ctx, ox, oy, "right", 0.58, 0.7, 0.95, 4, 7.5, "#f1e7d6");
    gableRoof(ctx, ox, oy, 0.2, 0.2, 1, 0.85, 11, 8, "#544c49", "#b5412f");
    // Bales of hay
    for (const [x, y] of [
      [0.36, 0.98],
      [0.56, 0.98],
      [0.76, 0.98],
    ]) {
      cylinder(ctx, ox, oy, x, y, 0.07, 0, 4, "#d9b84e", "#ecd272");
    }
    // The silo, under a round cap
    cylinder(ctx, ox, oy, 1.36, 1.3, 0.19, 0, 24, "#dcdcd6", "#b9bcc0");
    cylinder(ctx, ox, oy, 1.36, 1.3, 0.19, 12, 13.2, "#b9bcc0", "#b9bcc0");
    cylinder(ctx, ox, oy, 1.36, 1.3, 0.13, 24, 26.5, "#b9bcc0", "#cdd0d3");
    // And the house
    box(ctx, ox, oy, 1.34, 1.52, 1.82, 1.84, 0, 7, "#efe6d2");
    windowBand(ctx, ox, oy, "left", 1.42, 1.52, 1.84, 0, 5.5, DOOR);
    windowBand(ctx, ox, oy, "left", 1.6, 1.74, 1.84, 2.5, 5.5, GLASS);
    windowBand(ctx, ox, oy, "right", 1.6, 1.76, 1.82, 2.5, 5.5, GLASS);
    gableRoof(ctx, ox, oy, 1.3, 1.48, 1.86, 1.88, 7, 5, "#8c5a44", "#efe6d2");
  },

  factory(ctx, ox, oy) {
    ground(ctx, ox, oy, "#a8a49c");
    cylinder(ctx, ox, oy, 0.45, 0.35, 0.1, 0, 44, "#a4614a", "#4a3a35");
    cylinder(ctx, ox, oy, 0.45, 0.35, 0.1, 36, 39, "#e6dccb");
    cylinder(ctx, ox, oy, 1.5, 0.45, 0.22, 0, 14, "#d2d6d9");
    cylinder(ctx, ox, oy, 1.5, 0.45, 0.22, 10, 11.2, "#9da2a7", "#9da2a7");
    box(ctx, ox, oy, 0.2, 0.6, 1.3, 1.8, 0, 16, "#b56b4d");
    for (const z of [3.5, 10]) {
      windowBand(ctx, ox, oy, "left", 0.3, 1.2, 1.8, z, z + 4, GLASS);
      windowBand(ctx, ox, oy, "right", 0.7, 1.7, 1.3, z, z + 4, GLASS);
    }
    windowBand(ctx, ox, oy, "left", 0.62, 0.86, 1.8, 0, 8, "#55595f");
    // A roof of ridges side by side, as over every factory floor
    for (let bay = 0; bay < 3; bay++) {
      const x = 0.2 + (bay * 1.1) / 3;
      gableRoof(
        ctx,
        ox,
        oy,
        x,
        0.6,
        x + 1.1 / 3,
        1.8,
        16,
        5,
        "#8e9296",
        "#b56b4d",
        false
      );
    }
    box(ctx, ox, oy, 1.3, 0.95, 1.82, 1.8, 0, 11, "#c79274", "#9a9ea2");
    windowBand(ctx, ox, oy, "left", 1.38, 1.74, 1.8, 0, 7, "#55595f");
    windowBand(ctx, ox, oy, "right", 1.05, 1.7, 1.82, 5, 8.5, GLASS);
    box(ctx, ox, oy, 1.42, 1.2, 1.6, 1.4, 11, 13.5, "#8f959b", "#6f757c");
  },

  oil_wells(ctx, ox, oy) {
    ground(ctx, ox, oy, "#a0957a");
    const wells: [number, number][] = [
      [0.5, 0.5],
      [1.45, 0.62],
      [0.62, 1.42],
    ];
    // What was spilled, and the pipes from the wells to the tank
    for (const [x, y] of wells) {
      const { px, py } = spot(ox, oy, x + 0.08, y + 0.08);
      oval(ctx, px, py, 11, 5.5, "#8f8468");
      oval(ctx, px + 1.5, py + 0.5, 5, 2.5, "#6f6753");
    }
    for (const [x, y] of wells) {
      strut(ctx, ox, oy, [x, y, 1], [x, 1.2, 1], 1.4, "#6f757c");
      strut(ctx, ox, oy, [x, 1.2, 1], [1.3, 1.2, 1], 1.4, "#6f757c");
    }
    for (const [x, y] of wells) {
      lattice(ctx, ox, oy, x, y, 0.13, 0.03, 0, 30, "#3a3d42");
    }
    cylinder(ctx, ox, oy, 1.36, 1.22, 0.17, 0, 11, "#d9d4c6", "#b9b4a6");
    cylinder(ctx, ox, oy, 1.36, 1.22, 0.17, 7.5, 8.7, "#c8553d", "#c8553d");
    box(ctx, ox, oy, 1.36, 1.5, 1.8, 1.82, 0, 7, "#c9c2b2", "#7d8187");
    windowBand(ctx, ox, oy, "left", 1.44, 1.54, 1.82, 0, 5.5, DOOR);
    windowBand(ctx, ox, oy, "left", 1.62, 1.74, 1.82, 2.5, 5.5, GLASS);
    for (const x of [1.0, 1.12]) {
      cylinder(ctx, ox, oy, x, 1.68, 0.045, 0, 5, "#b5412f", "#8f3325");
    }
  },

  refinery(ctx, ox, oy) {
    ground(ctx, ox, oy, "#a2a29d");
    // Tanks, each with a walkway around its rim
    const tanks: [number, number, number, number, string][] = [
      [0.5, 0.5, 0.32, 16, "#e6e6e1"],
      [1.38, 0.45, 0.27, 20, "#d2d6d9"],
      [0.5, 1.4, 0.3, 14, "#ebe6d8"],
    ];
    strut(ctx, ox, oy, [0.5, 0.5, 2], [0.5, 1.4, 2], 1.6, "#8d9399");
    strut(ctx, ox, oy, [0.5, 0.98, 2], [1.36, 0.98, 2], 1.6, "#8d9399");
    strut(ctx, ox, oy, [1.38, 0.45, 2], [1.38, 1.3, 2], 1.6, "#8d9399");
    for (const [x, y, radius, height, color] of tanks) {
      const rim = height - 4;
      cylinder(ctx, ox, oy, x, y, radius, 0, height, color);
      cylinder(ctx, ox, oy, x, y, radius, rim, rim + 1.2, "#9da2a7", "#9da2a7");
      cylinder(ctx, ox, oy, x, y, radius, rim + 1.2, height, color);
      cylinder(ctx, ox, oy, x, y, radius / 4, height, height + 1.5, "#9da2a7");
    }
    box(ctx, ox, oy, 0.86, 0.9, 1.2, 1.08, 0, 5, "#7d8187");
    // The column where the oil is boiled apart, with a platform at each
    // level that something is drawn off at
    let foot = 0;
    for (const z of [12, 22, 32, 44]) {
      cylinder(ctx, ox, oy, 1.36, 1.3, 0.11, foot, z, "#b9bec4");
      if (z < 44) {
        cylinder(ctx, ox, oy, 1.36, 1.3, 0.15, z, z + 1, "#6f757c", "#8d9399");
      }
      foot = z + 1;
    }
    cylinder(ctx, ox, oy, 1.36, 1.3, 0.11, 38, 41, "#c8553d");
    cylinder(ctx, ox, oy, 1.36, 1.3, 0.11, 41, 44, "#b9bec4");
    box(ctx, ox, oy, 0.96, 1.5, 1.3, 1.82, 0, 7, "#d9d4c6", "#8d9399");
    windowBand(ctx, ox, oy, "left", 1.02, 1.12, 1.82, 0, 5.5, "#55595f");
    windowBand(ctx, ox, oy, "left", 1.16, 1.26, 1.82, 2.5, 5.5, GLASS);
    cylinder(ctx, ox, oy, 1.68, 1.52, 0.06, 0, 34, "#a7adb4");
    const flameX = ox + (1.68 - 1.52) * HALF_W;
    const flameY = oy + (1.68 + 1.52) * HALF_H - 34;
    ctx.beginPath();
    ctx.moveTo(flameX - 3, flameY);
    ctx.quadraticCurveTo(flameX - 1, flameY - 5, flameX, flameY - 9);
    ctx.quadraticCurveTo(flameX + 2, flameY - 4, flameX + 3, flameY);
    ctx.closePath();
    ctx.fillStyle = ink("#f59e0b");
    ctx.fill();
  },

  gold_mine(ctx, ox, oy) {
    ground(ctx, ox, oy, "#9c8f7a");
    mound(ctx, ox, oy, 0.55, 0.55, 0.42, 22, "#8a7c66", 1);
    // The way into the hill, and the rails out of it
    flat(ctx, ox, oy, 0.72, 0.96, 0.8, 1.9, "#7d725f");
    box(ctx, ox, oy, 0.62, 0.86, 0.9, 0.96, 0, 9, "#6b4a2b", "#4a3a2c");
    windowBand(ctx, ox, oy, "left", 0.68, 0.84, 0.96, 0, 7, "#1f1c1a");
    // The headframe over the shaft
    box(ctx, ox, oy, 1.28, 0.38, 1.66, 0.76, 0, 9, "#a58a66", "#80848a");
    windowBand(ctx, ox, oy, "left", 1.4, 1.54, 0.76, 0, 6, "#4a3a2c");
    lattice(ctx, ox, oy, 1.47, 0.57, 0.14, 0.06, 9, 34, "#55595f");
    wheel(ctx, ox, oy, 1.47, 0.57, 40.5, 4, false, null, "#3a3d42");
    box(ctx, ox, oy, 0.3, 1.25, 0.62, 1.7, 0, 9, "#b08a5e");
    windowBand(ctx, ox, oy, "left", 0.36, 0.46, 1.7, 0, 6, DOOR);
    windowBand(ctx, ox, oy, "right", 1.36, 1.56, 0.62, 3.5, 6.5, GLASS);
    gableRoof(
      ctx,
      ox,
      oy,
      0.26,
      1.21,
      0.66,
      1.74,
      9,
      5,
      "#6a5a4a",
      "#b08a5e",
      false
    );
    box(ctx, ox, oy, 0.68, 1.36, 0.84, 1.58, 1, 5, "#7d8187", "#e2b93b");
    mound(ctx, ox, oy, 1.45, 1.45, 0.26, 9, "#e2b93b");
    mound(ctx, ox, oy, 1.66, 1.14, 0.16, 6, "#f0cf5a");
  },

  bank(ctx, ox, oy) {
    ground(ctx, ox, oy, "#b9b5ab");
    flat(ctx, ox, oy, 0.2, 1.5, 1.8, 1.9, "#cdc8bc");
    // Steps up to a front of columns under a pediment
    box(ctx, ox, oy, 0.22, 0.22, 1.78, 1.52, 0, 3, "#d8d2c4");
    box(ctx, ox, oy, 0.3, 0.3, 1.7, 1.4, 3, 26, "#ece5d3");
    for (let column = 0; column < 6; column++) {
      const x = 0.4 + column * 0.22;
      windowBand(ctx, ox, oy, "left", x, x + 0.1, 1.4, 5, 22, "#b9ae97");
    }
    windowBand(ctx, ox, oy, "left", 0.9, 1.1, 1.4, 3, 14, "#5a4632");
    for (const z of [7, 16]) {
      windowBand(ctx, ox, oy, "right", 0.42, 1.28, 1.7, z, z + 5, GLASS);
    }
    box(ctx, ox, oy, 0.26, 0.26, 1.74, 1.44, 26, 29, "#d8d2c4");
    gableRoof(
      ctx,
      ox,
      oy,
      0.26,
      0.26,
      1.74,
      1.44,
      29,
      8,
      "#8f9aa3",
      "#ece5d3",
      false
    );
  },

  copper_mine(ctx, ox, oy) {
    ground(ctx, ox, oy, "#b89468");
    // An open pit, dug down in steps, with the road down into it
    flat(ctx, ox, oy, 0.15, 0.15, 1.2, 1.2, "#a67c52");
    flat(ctx, ox, oy, 0.3, 0.3, 1.05, 1.05, "#8f6541");
    flat(ctx, ox, oy, 0.45, 0.45, 0.9, 0.9, "#754f33");
    flat(ctx, ox, oy, 0.58, 0.58, 0.78, 0.78, "#5c3d28");
    flat(ctx, ox, oy, 0.62, 0.78, 0.72, 1.2, "#c9a377");
    // The crusher, and the belt that feeds it
    box(ctx, ox, oy, 1.35, 0.3, 1.75, 0.8, 0, 16, "#8d9197", "#6f7379");
    windowBand(ctx, ox, oy, "left", 1.42, 1.54, 0.8, 0, 6, "#3f4349");
    windowBand(ctx, ox, oy, "left", 1.58, 1.7, 0.8, 9, 12.5, GLASS);
    windowBand(ctx, ox, oy, "right", 0.38, 0.72, 1.75, 9, 12.5, GLASS);
    box(ctx, ox, oy, 1.45, 0.42, 1.65, 0.62, 16, 19, "#6f7379", "#55595f");
    strut(ctx, ox, oy, [1.52, 1.1, 0], [1.52, 1.1, 5.5], 1.2, "#55595f");
    quad(
      ctx,
      ox,
      oy,
      [
        [1.44, 0.8, 9],
        [1.6, 0.8, 9],
        [1.6, 1.36, 2.5],
        [1.44, 1.36, 2.5],
      ],
      "#55595f"
    );
    mound(ctx, ox, oy, 1.52, 1.56, 0.3, 12, "#b5673c");
    mound(ctx, ox, oy, 0.5, 1.6, 0.22, 8, "#9a5a36");
    // A truck for the ore
    box(ctx, ox, oy, 0.86, 1.52, 1.14, 1.72, 1, 5, "#e2a52b", "#9a5a36");
    box(ctx, ox, oy, 0.86, 1.72, 1.14, 1.84, 1, 6.5, "#f0c040", "#d99a25");
  },

  smelter(ctx, ox, oy) {
    ground(ctx, ox, oy, "#9f9c95");
    for (const x of [0.4, 0.8]) {
      cylinder(ctx, ox, oy, x, 0.4, 0.1, 0, 46, "#7d6a60", "#2f2a28");
      cylinder(ctx, ox, oy, x, 0.4, 0.1, 36, 39, "#d8d2c4");
    }
    box(ctx, ox, oy, 0.2, 0.7, 1.4, 1.75, 0, 20, "#8a5f4c", "#6d7177");
    // Light of the furnaces inside
    windowBand(ctx, ox, oy, "left", 0.35, 0.65, 1.75, 0, 9, "#f59e0b");
    windowBand(ctx, ox, oy, "left", 0.85, 1.25, 1.75, 11, 16, GLASS);
    windowBand(ctx, ox, oy, "left", 0.85, 1.25, 1.75, 3, 8, GLASS);
    windowBand(ctx, ox, oy, "right", 0.85, 1.6, 1.4, 11, 16, GLASS);
    windowBand(ctx, ox, oy, "right", 0.85, 1.6, 1.4, 3, 8, GLASS);
    gableRoof(ctx, ox, oy, 0.2, 0.7, 1.4, 1.75, 20, 5, "#5d6167", "#8a5f4c");
    // Vents along the ridge of the roof
    for (const x of [0.4, 0.74, 1.08]) {
      box(ctx, ox, oy, x, 1.17, x + 0.16, 1.28, 23.5, 26.5, "#7d8187");
    }
    cylinder(ctx, ox, oy, 1.6, 0.5, 0.2, 0, 18, "#b9bec4");
    cylinder(ctx, ox, oy, 1.6, 0.5, 0.2, 13, 14.2, "#8d9399", "#8d9399");
    cylinder(ctx, ox, oy, 1.6, 0.5, 0.2, 14.2, 18, "#b9bec4");
    // Ore that came in, and the copper that goes out
    mound(ctx, ox, oy, 1.66, 1.1, 0.2, 8, "#b5673c");
    box(ctx, ox, oy, 1.5, 1.48, 1.82, 1.62, 0, 3, "#c9743f", "#e0935a");
    box(ctx, ox, oy, 1.5, 1.66, 1.82, 1.8, 0, 3, "#c9743f", "#e0935a");
    box(ctx, ox, oy, 1.5, 1.57, 1.82, 1.71, 3, 6, "#c9743f", "#e0935a");
  },

  water_supply(ctx, ox, oy) {
    ground(ctx, ox, oy, "#d9c48e");
    // A spring, and the pond it fills
    const px = ox + (0.75 - 0.8) * HALF_W;
    const py = oy + (0.75 + 0.8) * HALF_H;
    ctx.beginPath();
    ctx.ellipse(px, py, 24, 11, 0, 0, Math.PI * 2);
    ctx.fillStyle = ink("#7aa36a");
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(px, py, 20, 8.5, 0, 0, Math.PI * 2);
    ctx.fillStyle = ink(look.water);
    ctx.fill();
    drawTree(ctx, px - 22, py - 2, look.leafy.kind, look.leafy.color, 0.9);
    drawTree(ctx, px + 4, py - 11, look.leafy.kind, look.leafy.color, 0.75);
    // A wind pump: its wheel faces the wind, on a tail that turns it there
    lattice(ctx, ox, oy, 1.5, 0.5, 0.11, 0.03, 0, 32, "#3a3d42");
    strut(ctx, ox, oy, [1.5, 0.3, 34], [1.5, 0.5, 34], 1.2, "#3a3d42");
    quad(
      ctx,
      ox,
      oy,
      [
        [1.5, 0.22, 37],
        [1.5, 0.34, 36],
        [1.5, 0.34, 32],
        [1.5, 0.22, 31],
      ],
      "#c8553d"
    );
    wheel(ctx, ox, oy, 1.5, 0.56, 34, 7.5, false, "#c9ced4", "#8d9399");
    wheel(ctx, ox, oy, 1.5, 0.565, 34, 1.8, false, "#3a3d42", null);
    // The pipe from the pump to the tank, and the pump house
    strut(ctx, ox, oy, [1.5, 0.5, 1], [1.5, 1.0, 1], 1.4, "#8d9399");
    strut(ctx, ox, oy, [1.5, 1.0, 1], [1.02, 1.55, 1], 1.4, "#8d9399");
    cylinder(ctx, ox, oy, 1.02, 1.55, 0.13, 0, 9, "#b9bec4", "#8fbfe0");
    box(ctx, ox, oy, 1.25, 1.3, 1.75, 1.72, 0, 9, "#eadfc6", "#a7adb4");
    windowBand(ctx, ox, oy, "left", 1.34, 1.46, 1.72, 0, 6, DOOR);
    windowBand(ctx, ox, oy, "left", 1.54, 1.68, 1.72, 3, 6.5, GLASS);
    windowBand(ctx, ox, oy, "right", 1.4, 1.62, 1.75, 3, 6.5, GLASS);
  },

  water_tower(ctx, ox, oy) {
    ground(ctx, ox, oy, "#cdbb8c");
    const legs: [number, number][] = [
      [0.62, 0.62],
      [1.02, 0.62],
      [1.02, 1.02],
      [0.62, 1.02],
    ];
    // Bars between the legs hold them together
    legs.forEach(([x, y], index) => {
      const [nextX, nextY] = legs[(index + 1) % 4];
      strut(ctx, ox, oy, [x, y, 3], [nextX, nextY, 15], 0.9, "#6f757c");
      strut(ctx, ox, oy, [x, y, 15], [nextX, nextY, 27], 0.9, "#6f757c");
    });
    for (const [x, y] of legs) {
      cylinder(ctx, ox, oy, x, y, 0.035, 0, 30, "#6f757c");
    }
    cylinder(ctx, ox, oy, 0.82, 0.82, 0.07, 0, 30, "#8d9399");
    cylinder(ctx, ox, oy, 0.82, 0.82, 0.38, 30, 46, "#dfe6ea", "#c2ccd2");
    cylinder(ctx, ox, oy, 0.82, 0.82, 0.38, 36, 39, "#5aa7d8");
    cylinder(ctx, ox, oy, 0.82, 0.82, 0.1, 46, 49, "#a7adb4");
    strut(ctx, ox, oy, [0.82, 1.02, 1], [0.82, 1.5, 1], 1.4, "#8d9399");
    box(ctx, ox, oy, 1.3, 1.25, 1.75, 1.7, 0, 9, "#eadfc6", "#b98a62");
    windowBand(ctx, ox, oy, "left", 1.45, 1.6, 1.7, 0, 6, DOOR);
    windowBand(ctx, ox, oy, "right", 1.36, 1.58, 1.75, 3, 6.5, GLASS);
    cylinder(ctx, ox, oy, 0.45, 1.55, 0.16, 0, 8, "#b9bec4", "#8fbfe0");
    strut(ctx, ox, oy, [0.61, 1.55, 1], [0.82, 1.5, 1], 1.4, "#8d9399");
  },

  plantation(ctx, ox, oy) {
    ground(ctx, ox, oy, "#6fae4e");
    // Fruit trees in rows
    for (let row = 0; row < 4; row++) {
      for (let column = 0; column < 4; column++) {
        if (row > 1 && column > 1) {
          continue;
        }
        const x = 0.26 + column * 0.42;
        const y = 0.26 + row * 0.42;
        const px = ox + (x - y) * HALF_W;
        const py = oy + (x + y) * HALF_H;
        groundShadow(ctx, px, py, 6);
        upright(ctx, px, py, (ctx) => {
          ctx.fillStyle = ink("#6b4a2b");
          ctx.fillRect(px - 1, py - 5, 2, 5);
          circle(ctx, px, py - 9, 6, "#3f8f3a");
          for (const [dx, dy] of [
            [-2.5, -1],
            [2, 1.5],
            [0.5, -3.5],
          ]) {
            circle(ctx, px + dx, py - 9 + dy, 1.3, "#f08a2c");
          }
        });
      }
    }
    box(ctx, ox, oy, 1.2, 1.25, 1.8, 1.75, 0, 9, "#e9d9b0");
    windowBand(ctx, ox, oy, "left", 1.4, 1.6, 1.75, 0, 6, "#7a5236");
    gableRoof(ctx, ox, oy, 1.15, 1.2, 1.85, 1.8, 9, 7, "#b5533c", "#e9d9b0");
  },

  food_plant(ctx, ox, oy) {
    ground(ctx, ox, oy, "#aaa69d");
    // Silos, with a walkway across their tops
    for (const x of [0.38, 0.72, 1.06]) {
      cylinder(ctx, ox, oy, x, 0.4, 0.15, 0, 30, "#e3e6e8", "#bfc5ca");
    }
    box(ctx, ox, oy, 0.3, 0.36, 1.14, 0.44, 30, 31.5, "#8d9399");
    box(ctx, ox, oy, 0.2, 0.75, 1.45, 1.8, 0, 16, "#f0ede4", "#b9bec4");
    box(ctx, ox, oy, 0.2, 0.75, 1.45, 1.8, 16, 18, "#3f8fbf", "#b9bec4");
    windowBand(ctx, ox, oy, "left", 0.3, 1.35, 1.8, 7, 11, GLASS);
    windowBand(ctx, ox, oy, "right", 0.85, 1.7, 1.45, 7, 11, GLASS);
    // The doors that the lorries back up to
    for (const x of [0.36, 0.66, 0.96]) {
      windowBand(ctx, ox, oy, "left", x, x + 0.22, 1.8, 0, 5, "#55595f");
    }
    for (const x of [0.4, 0.84]) {
      box(ctx, ox, oy, x, 1.1, x + 0.22, 1.36, 18, 20.5, "#8f959b", "#6f757c");
    }
    box(ctx, ox, oy, 1.45, 1.15, 1.85, 1.8, 0, 9, "#d9d4c6", "#9da2a7");
    windowBand(ctx, ox, oy, "left", 1.52, 1.62, 1.8, 0, 6, DOOR);
    windowBand(ctx, ox, oy, "left", 1.68, 1.8, 1.8, 3, 6.5, GLASS);
    windowBand(ctx, ox, oy, "right", 1.24, 1.7, 1.85, 3, 6.5, GLASS);
    cylinder(ctx, ox, oy, 1.6, 0.5, 0.07, 0, 36, "#b9bec4", "#4a4a4a");
    cylinder(ctx, ox, oy, 1.6, 0.5, 0.07, 28, 31, "#3f8fbf");
    cylinder(ctx, ox, oy, 1.6, 0.5, 0.07, 31, 36, "#b9bec4", "#4a4a4a");
  },

  fishing_camp(ctx, ox, oy) {
    ground(ctx, ox, oy, "#e6edf2");
    // A frozen lake, with holes cut in the ice to fish through
    const lake = spot(ox, oy, 0.82, 0.86);
    oval(ctx, lake.px, lake.py, 29, 13, "#d3e5ee");
    oval(ctx, lake.px, lake.py, 25, 11, "#b5d6e8");
    for (const [dx, dy] of [
      [-13, 1],
      [-2, 6],
      [13, -1],
    ]) {
      oval(ctx, lake.px + dx, lake.py + dy, 3.2, 1.6, "#2f5d82");
    }
    // Huts out on the ice
    box(ctx, ox, oy, 0.5, 0.42, 0.72, 0.64, 0, 7, "#b9543f");
    gableRoof(ctx, ox, oy, 0.47, 0.39, 0.75, 0.67, 7, 4, SNOW, "#b9543f");
    box(ctx, ox, oy, 0.98, 0.84, 1.18, 1.04, 0, 7, "#3f7fa6");
    gableRoof(ctx, ox, oy, 0.95, 0.81, 1.21, 1.07, 7, 4, SNOW, "#3f7fa6");
    rack(ctx, ox, oy, 1.3, 1.85, 0.5, 11, (x, y) => {
      oval(ctx, x, y + 3.5, 1.1, 3, "#9fb6c4");
    });
    box(ctx, ox, oy, 1.22, 1.25, 1.8, 1.72, 0, 10, "#8a6a55");
    windowBand(ctx, ox, oy, "left", 1.42, 1.58, 1.72, 0, 6, DOOR);
    gableRoof(ctx, ox, oy, 1.18, 1.21, 1.84, 1.76, 10, 7, SNOW, "#8a6a55");
    box(ctx, ox, oy, 0.4, 1.5, 0.62, 1.72, 0, 4, "#c9a36b");
    box(ctx, ox, oy, 0.66, 1.56, 0.86, 1.76, 0, 4, "#b98f58");
  },

  cannery(ctx, ox, oy) {
    ground(ctx, ox, oy, "#d5dde3");
    cylinder(ctx, ox, oy, 0.42, 0.32, 0.09, 0, 42, "#9a4f43", "#3a3d42");
    cylinder(ctx, ox, oy, 1.62, 0.48, 0.2, 0, 18, "#c9ced4");
    box(ctx, ox, oy, 0.2, 0.6, 1.42, 1.8, 0, 15, "#4f7f9c");
    windowBand(ctx, ox, oy, "left", 0.3, 0.5, 1.8, 0, 7, "#33414c");
    windowBand(ctx, ox, oy, "left", 0.62, 1.32, 1.8, 7, 11, GLASS);
    windowBand(ctx, ox, oy, "right", 0.75, 1.65, 1.42, 7, 11, GLASS);
    gableRoof(ctx, ox, oy, 0.16, 0.56, 1.46, 1.84, 15, 7, SNOW, "#4f7f9c");
    // Crates of tins, ready to go
    box(ctx, ox, oy, 1.54, 1.15, 1.8, 1.41, 0, 5, "#c9a36b");
    box(ctx, ox, oy, 1.54, 1.46, 1.8, 1.72, 0, 5, "#b98f58");
    box(ctx, ox, oy, 1.58, 1.28, 1.78, 1.56, 5, 9, "#d1ad76");
  },

  ice_quarry(ctx, ox, oy) {
    ground(ctx, ox, oy, "#e6edf2");
    // A frozen lake, sawn out block by block down to the water
    flat(ctx, ox, oy, 0.12, 0.12, 1.26, 1.26, "#cfe6f1");
    flat(ctx, ox, oy, 0.28, 0.28, 1.1, 1.1, "#a9d3e6");
    flat(ctx, ox, oy, 0.44, 0.44, 0.94, 0.94, "#7fb7d3");
    flat(ctx, ox, oy, 0.58, 0.58, 0.8, 0.8, "#4f86bd");
    for (const [x, y, z] of [
      [1.4, 0.26, 0],
      [1.64, 0.26, 0],
      [1.52, 0.26, 6],
      [1.4, 0.56, 0],
      [1.64, 0.56, 0],
    ]) {
      box(ctx, ox, oy, x, y, x + 0.22, y + 0.22, z, z + 6, ICE, ICE_TOP);
    }
    lattice(ctx, ox, oy, 1.02, 1.5, 0.11, 0.03, 0, 26, "#3a3d42");
    box(ctx, ox, oy, 1.3, 1.3, 1.78, 1.72, 0, 9, "#b9543f");
    windowBand(ctx, ox, oy, "left", 1.46, 1.6, 1.72, 0, 6, DOOR);
    gableRoof(ctx, ox, oy, 1.26, 1.26, 1.82, 1.76, 9, 6, SNOW, "#b9543f");
    // A sled with a block on it
    box(ctx, ox, oy, 0.34, 1.52, 0.78, 1.74, 0, 2, "#8a6a45");
    box(ctx, ox, oy, 0.44, 1.54, 0.68, 1.72, 2, 8, ICE, ICE_TOP);
  },

  ice_hotel(ctx, ox, oy) {
    ground(ctx, ox, oy, "#e6edf2");
    dome(ctx, ox, oy, 0.84, 0.8, 0.52, 32, "#dff1f8");
    const flag = spot(ox, oy, 0.84, 0.8);
    ctx.strokeStyle = ink("#55595f");
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(flag.px, flag.py - 32);
    ctx.lineTo(flag.px, flag.py - 44);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(flag.px, flag.py - 44);
    ctx.lineTo(flag.px + 8, flag.py - 41.5);
    ctx.lineTo(flag.px, flag.py - 39);
    ctx.closePath();
    ctx.fillStyle = ink("#c8553d");
    ctx.fill();
    dome(ctx, ox, oy, 1.56, 0.62, 0.27, 17, "#d3ebf5");
    dome(ctx, ox, oy, 0.6, 1.56, 0.27, 17, "#e9f6fb");
    // A hall of ice blocks, with a light on inside
    box(ctx, ox, oy, 1.24, 1.24, 1.8, 1.74, 0, 12, ICE, ICE_TOP);
    windowBand(ctx, ox, oy, "left", 1.32, 1.5, 1.74, 0, 8, "#35576f");
    windowBand(ctx, ox, oy, "left", 1.58, 1.72, 1.74, 4, 8, "#f6d77a");
    windowBand(ctx, ox, oy, "right", 1.34, 1.64, 1.8, 4, 8, "#f6d77a");
  },

  sand_pit(ctx, ox, oy) {
    ground(ctx, ox, oy, "#e6cf96");
    flat(ctx, ox, oy, 0.14, 0.14, 1.24, 1.24, "#d9bd7c");
    flat(ctx, ox, oy, 0.3, 0.3, 1.08, 1.08, "#c9a965");
    flat(ctx, ox, oy, 0.46, 0.46, 0.92, 0.92, "#b89552");
    // A digger down in the pit
    box(ctx, ox, oy, 0.56, 0.6, 0.8, 0.78, 0, 4, "#3a3d42");
    box(ctx, ox, oy, 0.58, 0.6, 0.78, 0.76, 4, 8, "#e2a52b");
    box(ctx, ox, oy, 0.58, 0.6, 0.68, 0.7, 8, 12, "#f0c040");
    const arm = spot(ox, oy, 0.76, 0.76);
    ctx.strokeStyle = ink("#c98a1f");
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(arm.px, arm.py - 8);
    ctx.lineTo(arm.px + 7, arm.py - 13);
    ctx.lineTo(arm.px + 11, arm.py - 2);
    ctx.stroke();
    mound(ctx, ox, oy, 1.56, 0.56, 0.3, 15, "#f0dfb4");
    // A belt carries the sand up into a hopper
    box(ctx, ox, oy, 0.86, 1.42, 1.3, 1.52, 5, 7, "#55595f");
    box(ctx, ox, oy, 1.3, 1.34, 1.52, 1.6, 0, 12, "#d98a2b", "#b36f1f");
    mound(ctx, ox, oy, 0.5, 1.58, 0.24, 9, "#ead29a");
    box(ctx, ox, oy, 1.58, 1.5, 1.84, 1.8, 0, 7, "#eadfc6", "#a7adb4");
  },

  glassworks(ctx, ox, oy) {
    ground(ctx, ox, oy, "#b9ad95");
    // The furnace stands inside a tall cone of brick
    cone(ctx, ox, oy, 0.62, 0.62, 0.4, 46, "#a8644a");
    const glow = spot(ox, oy, 0.74, 0.98);
    ctx.beginPath();
    ctx.ellipse(glow.px, glow.py, 4, 7, 0, Math.PI, 0);
    ctx.closePath();
    ctx.fillStyle = ink("#f59e0b");
    ctx.fill();
    mound(ctx, ox, oy, 1.56, 0.46, 0.22, 8, "#ead29a");
    box(ctx, ox, oy, 1, 0.92, 1.8, 1.76, 0, 14, "#b9785a", "#8e9296");
    windowBand(ctx, ox, oy, "left", 1.08, 1.72, 1.76, 3, 11, "#a9d9ea");
    windowBand(ctx, ox, oy, "right", 1, 1.68, 1.8, 3, 11, "#a9d9ea");
    // Panes of glass, standing in a rack
    for (const y of [1.42, 1.54, 1.66]) {
      box(ctx, ox, oy, 0.28, y, 0.76, y + 0.04, 0, 9, ICE, ICE_TOP);
    }
  },

  rubber_plantation(ctx, ox, oy) {
    ground(ctx, ox, oy, "#5f9c46");
    // Tall, thin trees in rows, each with a cut in its bark and a cup
    // under it
    for (let row = 0; row < 4; row++) {
      for (let column = 0; column < 4; column++) {
        if (row > 1 && column > 1) {
          continue;
        }
        const { px, py } = spot(
          ox,
          oy,
          0.26 + column * 0.42,
          0.26 + row * 0.42
        );
        groundShadow(ctx, px, py, 5);
        upright(ctx, px, py, (ctx) => {
          ctx.fillStyle = ink("#b9ad9a");
          ctx.fillRect(px - 1, py - 14, 2, 14);
          ctx.fillStyle = ink("#ffffff");
          ctx.fillRect(px - 1.6, py - 7, 3.2, 1.2);
          ctx.fillStyle = ink("#55595f");
          ctx.fillRect(px - 1.6, py - 5, 3.2, 2);
          circle(ctx, px, py - 17, 5.5, "#2f7d3a");
          circle(ctx, px - 1.5, py - 18.5, 3.3, "#3f9447");
        });
      }
    }
    // Sheets of rubber, hung out to dry
    rack(ctx, ox, oy, 1.15, 1.85, 1.2, 10, (x, y) => {
      ctx.fillStyle = ink("#ecdcae");
      ctx.fillRect(x - 2.2, y, 4.4, 7);
    });
    box(ctx, ox, oy, 1.22, 1.36, 1.8, 1.78, 0, 8, "#d9c9a6");
    windowBand(ctx, ox, oy, "left", 1.42, 1.58, 1.78, 0, 6, DOOR);
    gableRoof(ctx, ox, oy, 1.18, 1.32, 1.84, 1.82, 8, 6, "#6f7f52", "#d9c9a6");
  },

  tyre_factory(ctx, ox, oy) {
    ground(ctx, ox, oy, "#a5a39c");
    cylinder(ctx, ox, oy, 0.42, 0.36, 0.1, 0, 44, "#8d9399", "#3a3d42");
    box(ctx, ox, oy, 0.2, 0.65, 1.38, 1.8, 0, 17, "#d8d4c8", "#6f7379");
    box(ctx, ox, oy, 0.2, 0.65, 1.38, 1.8, 17, 19, "#e2a52b", "#6f7379");
    windowBand(ctx, ox, oy, "left", 0.3, 0.55, 1.8, 0, 7, "#55595f");
    windowBand(ctx, ox, oy, "left", 0.68, 1.28, 1.8, 8, 12, GLASS);
    windowBand(ctx, ox, oy, "right", 0.75, 1.7, 1.38, 8, 12, GLASS);
    // Tyres, in stacks
    const stacks: [number, number, number][] = [
      [1.64, 0.42, 4],
      [1.64, 0.74, 3],
      [1.6, 1.26, 5],
      [1.5, 1.6, 2],
      [1.76, 1.58, 3],
    ];
    for (const [x, y, count] of stacks) {
      for (let tyre = 0; tyre < count; tyre++) {
        cylinder(
          ctx,
          ox,
          oy,
          x,
          y,
          0.11,
          tyre * 3.2,
          tyre * 3.2 + 2.8,
          "#2b2b2e",
          "#3a3a3e"
        );
      }
      const top = (count - 1) * 3.2 + 2.8;
      cylinder(ctx, ox, oy, x, y, 0.05, top, top, "#8d9399", "#8d9399");
    }
  },

  cocoa_farm(ctx, ox, oy) {
    ground(ctx, ox, oy, "#6aa84f");
    // Low trees, with the pods growing straight from their trunks
    for (let row = 0; row < 3; row++) {
      for (let column = 0; column < 3; column++) {
        if (row === 2 && column === 2) {
          continue;
        }
        const { px, py } = spot(ox, oy, 0.28 + column * 0.4, 0.28 + row * 0.5);
        groundShadow(ctx, px, py, 6.5);
        upright(ctx, px, py, (ctx) => {
          ctx.fillStyle = ink("#6b4a2b");
          ctx.fillRect(px - 1.3, py - 9, 2.6, 9);
          circle(ctx, px, py - 13, 6.8, "#3c8a3c");
          circle(ctx, px - 2, py - 14.5, 4.2, "#4c9c46");
          oval(ctx, px - 2.4, py - 5.5, 1.3, 2.2, "#e2b93b");
          oval(ctx, px + 2.4, py - 3.6, 1.3, 2.2, "#c8553d");
          oval(ctx, px + 2, py - 8, 1.2, 2, "#e08a2c");
        });
      }
    }
    // Beans drying in the sun
    box(ctx, ox, oy, 1.42, 0.24, 1.84, 0.56, 0, 2.5, "#b9a27c", "#6b3f24");
    box(ctx, ox, oy, 1.42, 0.64, 1.84, 0.96, 0, 2.5, "#b9a27c", "#7a4a2b");
    box(ctx, ox, oy, 1.2, 1.24, 1.78, 1.72, 0, 8, "#d9b98c");
    windowBand(ctx, ox, oy, "left", 1.4, 1.56, 1.72, 0, 6, DOOR);
    hipRoof(ctx, ox, oy, 1.13, 1.17, 1.85, 1.79, 8, 9, "#c9a85a");
    cylinder(ctx, ox, oy, 0.98, 1.62, 0.08, 0, 5, "#c9b48a");
    cylinder(ctx, ox, oy, 0.8, 1.7, 0.08, 0, 5, "#bfa878");
  },

  chocolate_factory(ctx, ox, oy) {
    ground(ctx, ox, oy, "#a8a49c");
    cylinder(ctx, ox, oy, 0.42, 0.36, 0.1, 0, 44, "#b9785a", "#4a3a35");
    cylinder(ctx, ox, oy, 0.42, 0.36, 0.1, 34, 37, "#f3ead9");
    cylinder(ctx, ox, oy, 1.6, 0.48, 0.22, 0, 16, "#e9dcc3", "#c9b99a");
    box(ctx, ox, oy, 0.2, 0.65, 1.35, 1.8, 0, 18, "#7a4a2b", "#8e9296");
    box(ctx, ox, oy, 0.2, 0.65, 1.35, 1.8, 18, 20, "#f3ead9", "#8e9296");
    for (const z of [4, 11]) {
      windowBand(ctx, ox, oy, "left", 0.3, 1.25, 1.8, z, z + 4, "#f3d9a0");
      windowBand(ctx, ox, oy, "right", 0.75, 1.7, 1.35, z, z + 4, "#f3d9a0");
    }
    windowBand(ctx, ox, oy, "left", 0.68, 0.9, 1.8, 0, 8, "#3f2616");
    box(ctx, ox, oy, 1.35, 1.1, 1.82, 1.8, 0, 10, "#f3ead9", "#9a9ea2");
    windowBand(ctx, ox, oy, "right", 1.2, 1.7, 1.82, 3, 7, "#c8553d");
  },

  gem_mine(ctx, ox, oy) {
    ground(ctx, ox, oy, "#8a9a6a");
    mound(ctx, ox, oy, 0.6, 0.58, 0.46, 26, "#6f7a66", 1);
    // The way into the hill, and the rails that come out of it
    box(ctx, ox, oy, 0.64, 0.9, 0.94, 1, 0, 9, "#6b4a2b", "#4a3a2c");
    windowBand(ctx, ox, oy, "left", 0.71, 0.87, 1, 0, 7, "#1f1c1a");
    flat(ctx, ox, oy, 0.75, 1, 0.83, 1.8, "#6f6a60");
    box(ctx, ox, oy, 0.71, 1.4, 0.87, 1.6, 1, 5, "#8d9399", "#2fae77");
    const vein = spot(ox, oy, 1.5, 0.52);
    mound(ctx, ox, oy, 1.5, 0.52, 0.26, 7, "#7d8778");
    gem(ctx, vein.px - 6, vein.py - 1, 5, "#2fae77");
    gem(ctx, vein.px + 1, vein.py - 3, 7.5, "#27a06c");
    gem(ctx, vein.px + 8, vein.py + 1, 4, "#3cc48a");
    box(ctx, ox, oy, 1.24, 1.2, 1.8, 1.7, 0, 9, "#b08a5e");
    windowBand(ctx, ox, oy, "left", 1.44, 1.6, 1.7, 0, 6, DOOR);
    gableRoof(ctx, ox, oy, 1.2, 1.16, 1.84, 1.74, 9, 6, "#5f7a4a", "#b08a5e");
    const heap = spot(ox, oy, 0.36, 1.6);
    mound(ctx, ox, oy, 0.36, 1.6, 0.18, 5, "#7d8778");
    gem(ctx, heap.px, heap.py, 4, "#2fae77");
  },

  jeweller(ctx, ox, oy) {
    ground(ctx, ox, oy, "#b9b5ab");
    flat(ctx, ox, oy, 0.2, 1.5, 1.8, 1.9, "#cdc8bc");
    box(ctx, ox, oy, 0.3, 0.3, 1.7, 1.45, 0, 20, "#f1ebe0");
    // Shop windows under an awning
    windowBand(ctx, ox, oy, "left", 0.4, 0.82, 1.45, 2, 9, "#bfe3ee");
    windowBand(ctx, ox, oy, "left", 0.92, 1.08, 1.45, 0, 9, "#3a4a3f");
    windowBand(ctx, ox, oy, "left", 1.18, 1.6, 1.45, 2, 9, "#bfe3ee");
    windowBand(ctx, ox, oy, "right", 0.45, 1.3, 1.7, 2, 9, "#bfe3ee");
    box(ctx, ox, oy, 0.34, 1.45, 1.66, 1.56, 10, 12, "#1f6b4d", "#2a8a63");
    for (const from of [0.45, 0.88, 1.31]) {
      windowBand(ctx, ox, oy, "left", from, from + 0.24, 1.45, 14, 18, GLASS);
    }
    windowBand(ctx, ox, oy, "right", 0.45, 0.8, 1.7, 14, 18, GLASS);
    windowBand(ctx, ox, oy, "right", 0.95, 1.3, 1.7, 14, 18, GLASS);
    box(ctx, ox, oy, 0.26, 0.26, 1.74, 1.49, 20, 22, "#d8d2c4");
    // An emerald the size of a car, up on the roof
    box(ctx, ox, oy, 0.9, 0.78, 1.1, 0.98, 22, 25, "#8d9399");
    const sign = spot(ox, oy, 1, 0.88);
    gem(ctx, sign.px, sign.py - 25, 11, "#2fae77");
  },
};

export function createSprites(
  createCanvas: CanvasFactory,
  climate: Climate
): Sprites {
  const mine = LOOKS[climate];
  const make = (
    tiles: number,
    height: number,
    draw: (ctx: Ctx, ox: number, oy: number) => void
  ): Sprite =>
    makeSprite(createCanvas, tiles, height, (ctx, ox, oy) => {
      look = mine;
      draw(ctx, ox, oy);
    });

  // Randomly placed details start from a fixed seed per sprite, so that a
  // sprite looks the same every time it's drawn
  const trees: Sprite[][] = [];
  const TREE_VARIANTS = 10;
  for (let count = 1; count <= 3; count++) {
    const variants: Sprite[] = [];
    for (let variant = 0; variant < TREE_VARIANTS; variant++) {
      const seed = 7 + count * 41 + variant * 17;
      variants.push(
        make(1, 30, (ctx, ox, oy) =>
          drawTrees(ctx, ox, oy, createRng(seed), count, 1)
        )
      );
    }
    trees.push(variants);
  }

  // In the same order as `BUILDINGS`, with how tall each one can get and how
  // many shapes it comes in. Each shape comes in four colors. The tall ones
  // have the most shapes: they are what a town looks like from far away.
  const houseArtists = [
    { draw: drawCottage, height: 30, shapes: 6 },
    { draw: drawTownhouse, height: 34, shapes: 5 },
    { draw: drawOffice, height: 52, shapes: 3 },
    { draw: drawTower, height: 88, shapes: 9 },
    { draw: drawSkyscraper, height: 150, shapes: 9 },
  ];
  const houses = houseArtists.map(({ draw, height, shapes }) =>
    Array.from({ length: shapes * 4 }, (_, index) =>
      make(1, height, (ctx, ox, oy) =>
        draw(ctx, ox, oy, index % 4, Math.floor(index / 4))
      )
    )
  );
  // Then the places people go to, in that same order
  houses.push(
    [0, 1, 2, 3].map((color) =>
      make(1, 22, (ctx, ox, oy) => drawShops(ctx, ox, oy, color))
    ),
    [make(1, 60, drawChurch)],
    [0, 1, 2].map((variant) =>
      make(1, 30, (ctx, ox, oy) => drawPark(ctx, ox, oy, variant))
    ),
    [make(2, 46, drawStadium)],
    [make(1, 34, drawChapel)],
    [make(1, 72, drawCathedral)],
    [0, 1, 2].map((variant) =>
      make(1, 44, (ctx, ox, oy) => drawPond(ctx, ox, oy, variant))
    ),
    [make(1, 38, drawStatue)],
    [make(1, 38, drawMuseum)],
    [make(1, 58, drawMonument)],
    [make(1, 54, drawTemple)],
    [0, 1, 2, 3, 4, 5, 6, 7].map((index) =>
      make(1, 30, (ctx, ox, oy) =>
        drawCornerShop(ctx, ox, oy, index % 4, index >> 2)
      )
    ),
    [0, 1, 2, 3].map((color) =>
      make(1, 40, (ctx, ox, oy) => drawShoppingCentre(ctx, ox, oy, color))
    )
  );

  const industry = (type: IndustryType) =>
    make(2, 56, (ctx, ox, oy) =>
      INDUSTRY_ARTISTS[type](ctx, ox, oy, createRng(7))
    );

  return {
    trees,
    houses,
    industries: {
      coal_mine: industry("coal_mine"),
      power_station: industry("power_station"),
      forest: industry("forest"),
      sawmill: industry("sawmill"),
      farm: industry("farm"),
      factory: industry("factory"),
      oil_wells: industry("oil_wells"),
      refinery: industry("refinery"),
      gold_mine: industry("gold_mine"),
      bank: industry("bank"),
      copper_mine: industry("copper_mine"),
      smelter: industry("smelter"),
      water_supply: industry("water_supply"),
      water_tower: industry("water_tower"),
      plantation: industry("plantation"),
      food_plant: industry("food_plant"),
      fishing_camp: industry("fishing_camp"),
      cannery: industry("cannery"),
      ice_quarry: industry("ice_quarry"),
      ice_hotel: industry("ice_hotel"),
      sand_pit: industry("sand_pit"),
      glassworks: industry("glassworks"),
      rubber_plantation: industry("rubber_plantation"),
      tyre_factory: industry("tyre_factory"),
      cocoa_farm: industry("cocoa_farm"),
      chocolate_factory: industry("chocolate_factory"),
      gem_mine: industry("gem_mine"),
      jeweller: industry("jeweller"),
    },
  };
}
