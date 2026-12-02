import { TILE_H, TILE_W } from "../constants";
import { createRng, type Rng } from "../rng";
import type { Climate } from "../climate";
import type { IndustryType } from "../world";
import { grainPicture } from "./effects";
import {
  aerial,
  balcony,
  barrel,
  bench,
  bricks,
  car,
  chimneyPot,
  coneCap,
  cooler,
  courses,
  crate,
  crown as crownRail,
  deck,
  DETAILED,
  disc,
  dish,
  downpipe,
  extra,
  fence,
  flag,
  hoops,
  inset,
  joints,
  ladder,
  lamp,
  lamppost,
  lay,
  line,
  lorry,
  louvre,
  // Windows, doors and roofs are drawn in detail
  opening as windowBand,
  pallets,
  panel,
  patch,
  railing,
  seams,
  shutter,
  sign as signboard,
  skylight,
  solar,
  stairhead,
  staves,
  tiledGable as gableRoof,
  tiledHip as hipRoof,
  tiles,
  track,
  vent,
  waterTank,
} from "./details";
import {
  box,
  castShadows,
  type Ctx,
  cylinder,
  findGround,
  GLASS,
  HALF_H,
  HALF_W,
  quad,
  shade,
  SHADOW_ALPHA,
  SHADOW_SOFT,
  SHADOW_X,
  SHADOW_Y,
  soften,
  upright,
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

// A sprite with details on it takes longer to paint. So that the map
// doesn't stall when it is zoomed and every sprite on it needs more pixels
// at once, painting stops for the frame after this many milliseconds of
// it. The sprites that are left keep the picture that they have, which is
// a little blurry or sharper than it has to be, until a later frame.
const PAINT_BUDGET = 8;
let painted = 0;
let frameEnds = false;

// A frame is drawn in one go, so a timer can only go off after it
function countPainting(since: number) {
  painted += performance.now() - since;
  if (!frameEnds) {
    frameEnds = true;
    setTimeout(() => {
      painted = 0;
      frameEnds = false;
    }, 0);
  }
}

// The sprite's picture, with this many pixels per world pixel. Each sprite
// only keeps one version, so memory use doesn't grow while zooming.
export function spriteImage(sprite: Sprite, scale: number) {
  if (sprite.scale !== scale || sprite.theme !== currentTheme()) {
    // A picture in the colors of another theme can't wait
    const canWait = DETAILED && sprite.theme === currentTheme();
    if (!canWait || painted < PAINT_BUDGET) {
      const since = performance.now();
      paint(sprite, scale);
      if (DETAILED) {
        countPainting(since);
      }
    }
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

// A tree is a flat picture that stands on the ground at (x, y)
function drawTree(
  ctx: Ctx,
  x: number,
  y: number,
  kind: TreeKind,
  color: string,
  scale: number
) {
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
  groundShadow(ctx, x, y, treeShadow(kind, scale));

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
// What grows in window boxes and in tubs by the door
const FLOWERS = ["#d9534f", "#e0a030", "#f7d9e3", "#c48ad6"];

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
    deck(ctx, ox, oy, x0, y0, x1, y1, z + FLAT_ROOF, color);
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
    deck(ctx, ox, oy, x0, y0, x1, y1, z + FLAT_ROOF, color);
  } else {
    hipRoof(ctx, ox, oy, x0, y0, x1, y1, z, rise, color);
  }
}

// The walls of a house: a block, with what it is built of showing in the
// two sides that face the map. Boards, where houses are built of timber,
// and a darker foot along the ground everywhere else.
function walls(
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
  box(ctx, ox, oy, x0, y0, x1, y1, z0, z1, color, topColor);
  const sides = [
    ["left", x0, x1, y1, shade(color, 0.84)],
    ["right", y0, y1, x1, shade(color, 0.66)],
  ] as const;
  for (const [side, from, to, at, face] of sides) {
    if (look.timber) {
      courses(ctx, ox, oy, side, from, to, at, z0, z1, shade(face, 0.86), 1.3);
    } else if (color === BRICK) {
      bricks(ctx, ox, oy, side, from, to, at, z0, z1, face);
    } else if (z0 === 0 && !look.flatRoofs) {
      panel(ctx, ox, oy, side, from, to, at, 0, 1.1, shade(face, 0.86));
    }
    if (look.flatRoofs) {
      // The ends of the beams that hold up the roof
      for (let along = from + 0.05; along < to - 0.02; along += 0.09) {
        panel(
          ctx,
          ox,
          oy,
          side,
          along,
          along + 0.014,
          at,
          z1 - 1.5,
          z1 - 0.9,
          shade(face, 0.6)
        );
      }
    }
  }
}

// A plant that grows against a wall, or in a tub: `x` and `y` are where
// it stands
function shrub(
  ctx: Ctx,
  ox: number,
  oy: number,
  x: number,
  y: number,
  size = 1,
  flowers?: string
) {
  extra(() => {
    const { px, py } = spot(ox, oy, x, y);
    upright(ctx, px, py, (ctx) => {
      const green = look.leafy.color;
      oval(ctx, px, py - 1.6 * size, 2.4 * size, 2 * size, shade(green, 0.86));
      oval(
        ctx,
        px - 0.6 * size,
        py - 2.2 * size,
        1.5 * size,
        1.2 * size,
        green
      );
      if (flowers) {
        for (const [dx, dy] of [
          [-1.2, -1.4],
          [0.6, -2.6],
          [1.3, -1.1],
        ]) {
          oval(ctx, px + dx * size, py + dy * size, 0.5, 0.5, flowers);
        }
      }
    });
  });
}

// A box of flowers under a window
function flowerBox(
  ctx: Ctx,
  ox: number,
  oy: number,
  side: "left" | "right",
  from: number,
  to: number,
  at: number,
  z: number,
  flowers: string
) {
  panel(ctx, ox, oy, side, from, to, at, z - 1.5, z - 0.7, "#8a6642");
  panel(ctx, ox, oy, side, from, to, at, z - 0.9, z - 0.2, "#4f9a3f");
  for (let along = from + 0.012; along < to - 0.01; along += 0.03) {
    panel(
      ctx,
      ox,
      oy,
      side,
      along,
      along + 0.012,
      at,
      z - 0.5,
      z - 0.05,
      flowers
    );
  }
}

// A band of one color around the two sides of a block that face the map:
// a cornice, or a line between two floors
function band(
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
  panel(ctx, ox, oy, "left", x0, x1, y1, z0, z1, shade(color, 0.84));
  panel(ctx, ox, oy, "right", y0, y1, x1, z0, z1, shade(color, 0.66));
}

// The way into a big building: glass doors under a canopy
function entrance(
  ctx: Ctx,
  ox: number,
  oy: number,
  side: "left" | "right",
  from: number,
  to: number,
  at: number,
  height = 5.5,
  canopy = "#55595f"
) {
  extra(() => {
    const reach = 0.07;
    const [x0, y0, x1, y1] =
      side === "left"
        ? [from - 0.02, at, to + 0.02, at + reach]
        : [at, from - 0.02, at + reach, to + 0.02];
    lay(ctx, ox, oy, x0, y0, x1, y1, "#cfc9bb");
    doors(ctx, ox, oy, side, from, to, at, height);
    box(ctx, ox, oy, x0, y0, x1, y1, height + 0.2, height + 1, canopy);
  });
}

// Doors of glass, side by side in a dark frame
function doors(
  ctx: Ctx,
  ox: number,
  oy: number,
  side: "left" | "right",
  from: number,
  to: number,
  at: number,
  height: number
) {
  const dim = side === "left" ? 1 : 0.8;
  panel(ctx, ox, oy, side, from, to, at, 0, height, shade("#3a3d42", dim));
  const leaves = Math.max(2, Math.round((to - from) / 0.05));
  const wide = (to - from) / leaves;
  for (let leaf = 0; leaf < leaves; leaf++) {
    const a = from + leaf * wide;
    panel(
      ctx,
      ox,
      oy,
      side,
      a + wide * 0.1,
      a + wide * 0.9,
      at,
      0.4,
      height - 0.5,
      shade("#8fb4cc", dim)
    );
    const handle = leaf % 2 ? 0.16 : 0.74;
    panel(
      ctx,
      ox,
      oy,
      side,
      a + wide * handle,
      a + wide * (handle + 0.1),
      at,
      1.8,
      3.2,
      "#e9e7df"
    );
  }
}

// Things for sale behind a shop window: a row of them along the bottom
function wares(
  ctx: Ctx,
  ox: number,
  oy: number,
  side: "left" | "right",
  from: number,
  to: number,
  at: number,
  z: number
) {
  let index = Math.round(from * 20 + at * 10);
  for (let along = from + 0.02; along < to - 0.035; along += 0.045, index++) {
    panel(
      ctx,
      ox,
      oy,
      side,
      along,
      along + 0.028,
      at,
      z,
      z + 1.1 + (index % 3) * 0.5,
      shade(FLOWERS[index % FLOWERS.length], side === "left" ? 1 : 0.82)
    );
  }
}

// Blocks of stone in the two sides of a wall that face the map
function ashlar(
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
  every = 2.4
) {
  const sides = [
    ["left", x0, x1, y1, shade(color, 0.84)],
    ["right", y0, y1, x1, shade(color, 0.66)],
  ] as const;
  for (const [side, from, to, at, face] of sides) {
    const joint = shade(face, 0.93);
    courses(ctx, ox, oy, side, from, to, at, z0, z1, joint, every, 0.25);
    let row = 0;
    for (let z = z0; z < z1 - 0.2; z += every, row++) {
      const first = from + (row % 2 ? 0.07 : 0.035);
      for (let along = first; along < to - 0.01; along += 0.07) {
        line(
          ctx,
          ox,
          oy,
          side === "left"
            ? [
                [along, at, z],
                [along, at, Math.min(z1, z + every)],
              ]
            : [
                [at, along, z],
                [at, along, Math.min(z1, z + every)],
              ],
          joint,
          0.2
        );
      }
    }
  }
}

// What stained glass is made of
const PANES = ["#4f74b3", "#b0483f", "#d9a83f", "#3f8f7a", "#7a4fa8"];

// A tall window with a pointed top, full of stained glass
function lancet(
  ctx: Ctx,
  ox: number,
  oy: number,
  side: "left" | "right",
  from: number,
  to: number,
  at: number,
  z0: number,
  z1: number
) {
  extra(() => {
    const dim = side === "left" ? 1 : 0.82;
    const mid = (from + to) / 2;
    const rise = Math.min(2.6, (z1 - z0) * 0.35);
    const point = (along: number, z: number): [number, number, number] =>
      side === "left" ? [along, at, z] : [at, along, z];
    const shape = [
      point(from, z0),
      point(from, z1),
      point(mid, z1 + rise),
      point(to, z1),
      point(to, z0),
    ];
    patch(ctx, ox, oy, shape, shade(STAINED_GLASS, dim));
    const rows = Math.max(2, Math.round((z1 - z0) / 1.5));
    const tall = (z1 - z0) / rows;
    const seed = Math.round(from * 40 + at * 7);
    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < 2; column++) {
        if ((row + column) % 2 === 0) {
          continue;
        }
        const a = column === 0 ? from : mid;
        patch(
          ctx,
          ox,
          oy,
          [
            point(a, z0 + row * tall),
            point(a, z0 + (row + 1) * tall),
            point(a + (to - from) / 2, z0 + (row + 1) * tall),
            point(a + (to - from) / 2, z0 + row * tall),
          ],
          shade(PANES[(seed + row * 2 + column) % PANES.length], dim)
        );
      }
    }
    // The lead between the panes, and the stone around them
    const lead = shade("#2f3542", dim);
    line(ctx, ox, oy, [point(mid, z0), point(mid, z1 + rise)], lead, 0.25);
    for (let row = 1; row <= rows; row++) {
      line(
        ctx,
        ox,
        oy,
        [point(from, z0 + row * tall), point(to, z0 + row * tall)],
        lead,
        0.2
      );
    }
    line(ctx, ox, oy, [...shape, shape[0]], shade(STONE, 0.56 * dim), 0.4);
    panel(
      ctx,
      ox,
      oy,
      side,
      from - 0.008,
      to + 0.008,
      at,
      z0 - 0.6,
      z0,
      shade(STONE, dim)
    );
  });
}

// Something round on a wall: the face of a clock, or a rose window
function roundel(
  ctx: Ctx,
  ox: number,
  oy: number,
  side: "left" | "right",
  along: number,
  at: number,
  z: number,
  radius: number,
  rim: string,
  fill: string,
  spokes: number,
  spoke: string
) {
  extra(() => {
    const dim = side === "left" ? 1 : 0.82;
    // A tile is this long along a wall, in the units that heights are in
    const LONG = Math.hypot(HALF_W, HALF_H);
    const point = (angle: number, reach: number): [number, number, number] => {
      const a = along + (Math.cos(angle) * reach) / LONG;
      const height = z + Math.sin(angle) * reach;
      return side === "left" ? [a, at, height] : [at, a, height];
    };
    const ring = (reach: number) =>
      Array.from({ length: 20 }, (_, index) =>
        point((index / 20) * Math.PI * 2, reach)
      );
    patch(ctx, ox, oy, ring(radius), shade(rim, dim));
    patch(ctx, ox, oy, ring(radius * 0.8), shade(fill, dim));
    if (spokes > 2) {
      // A rose window: petals of colored glass between spokes of stone
      for (let index = 0; index < spokes; index++) {
        const angle = (index / spokes) * Math.PI * 2;
        const next = ((index + 1) / spokes) * Math.PI * 2;
        patch(
          ctx,
          ox,
          oy,
          [
            point(angle, radius * 0.36),
            point(angle, radius * 0.78),
            point(next, radius * 0.78),
            point(next, radius * 0.36),
          ],
          shade(PANES[index % PANES.length], dim)
        );
      }
      for (let index = 0; index < spokes; index++) {
        const angle = (index / spokes) * Math.PI * 2;
        line(
          ctx,
          ox,
          oy,
          [point(angle, 0), point(angle, radius * 0.8)],
          spoke,
          0.3
        );
      }
      patch(ctx, ox, oy, ring(radius * 0.22), shade(PANES[2], dim));
    } else {
      // A clock: its two hands, and a mark for every quarter of an hour
      for (let index = 0; index < 4; index++) {
        const angle = (index / 4) * Math.PI * 2;
        line(
          ctx,
          ox,
          oy,
          [point(angle, radius * 0.6), point(angle, radius * 0.76)],
          spoke,
          0.3
        );
      }
      line(
        ctx,
        ox,
        oy,
        [point(0, 0), point(Math.PI / 2, radius * 0.6)],
        spoke,
        0.35
      );
      line(ctx, ox, oy, [point(0, 0), point(-0.5, radius * 0.45)], spoke, 0.45);
    }
  });
}

// A cross on top of a spire
function cross(
  ctx: Ctx,
  ox: number,
  oy: number,
  x: number,
  y: number,
  z: number,
  height = 4,
  color = "#d9b44a"
) {
  line(
    ctx,
    ox,
    oy,
    [
      [x, y, z],
      [x, y, z + height],
    ],
    color,
    0.5
  );
  line(
    ctx,
    ox,
    oy,
    [
      [x - 0.022, y + 0.022, z + height * 0.68],
      [x + 0.022, y - 0.022, z + height * 0.68],
    ],
    color,
    0.5
  );
}

// The stones of a churchyard
function graves(
  ctx: Ctx,
  ox: number,
  oy: number,
  places: readonly (readonly [number, number])[]
) {
  extra(() => {
    places.forEach(([x, y], index) => {
      const stone = index % 2 ? "#b9b4a8" : "#a9a498";
      box(
        ctx,
        ox,
        oy,
        x,
        y,
        x + 0.035,
        y + 0.012,
        0,
        2.2 + (index % 3) * 0.4,
        stone
      );
      lay(
        ctx,
        ox,
        oy,
        x,
        y + 0.012,
        x + 0.035,
        y + 0.07,
        shade(look.lawn, 0.93)
      );
    });
  });
}

// A thin mark on the ground: a ripple, a crack, a line of paint
function mark(
  ctx: Ctx,
  ox: number,
  oy: number,
  points: readonly (readonly [number, number])[],
  color: string
) {
  extra(() =>
    quad(
      ctx,
      ox,
      oy,
      points.map(([x, y]) => [x, y, 0]),
      color
    )
  );
}

// A room on a roof for the machines of a building, with slats in its walls
function plantRoom(
  ctx: Ctx,
  ox: number,
  oy: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  z0: number,
  z1: number,
  color = "#9aa3ad"
) {
  box(ctx, ox, oy, x0, y0, x1, y1, z0, z1, color);
  if (z1 - z0 >= 2.4) {
    louvre(ctx, ox, oy, "left", x0 + 0.02, x1 - 0.02, y1, z0 + 0.7, z1 - 0.7);
    louvre(ctx, ox, oy, "right", y0 + 0.02, y1 - 0.02, x1, z0 + 0.7, z1 - 0.7);
  }
}

// What stands in the corners of a flat roof: one of a few sets, so that
// roofs next to each other differ
function rooftop(
  ctx: Ctx,
  ox: number,
  oy: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  z: number,
  kit: number
) {
  const [wide, deep] = [x1 - x0, y1 - y0];
  const size = Math.min(0.1, wide * 0.2, deep * 0.2);
  const at = (u: number, v: number) => [x0 + wide * u, y0 + deep * v] as const;
  const [lx, ly] = at(0.1, 0.7);
  const [rx, ry] = at(0.7, 0.1);
  const [fx, fy] = at(0.68, 0.68);
  switch (kit % 5) {
    case 0:
      cooler(ctx, ox, oy, lx, ly, z, size);
      cooler(ctx, ox, oy, rx, ry, z, size);
      vent(ctx, ox, oy, fx + size * 0.4, fy + size * 0.9, z);
      vent(ctx, ox, oy, fx + size * 0.9, fy + size * 0.4, z);
      break;
    case 1:
      solar(ctx, ox, oy, rx - size, ry, rx + size * 1.4, ry + size * 1.6, z);
      aerial(ctx, ox, oy, lx + size * 0.5, ly + size * 0.5, z, 7);
      vent(ctx, ox, oy, fx + size * 0.7, fy + size * 0.7, z);
      break;
    case 2:
      dish(ctx, ox, oy, lx + size * 0.5, ly + size * 0.5, z);
      cooler(ctx, ox, oy, rx, ry, z, size);
      skylight(
        ctx,
        ox,
        oy,
        fx - size,
        fy + size * 0.3,
        fx + size,
        fy + size,
        z
      );
      break;
    case 3:
      waterTank(ctx, ox, oy, rx + size * 0.5, ry + size * 0.6, z, size * 0.7);
      vent(ctx, ox, oy, lx + size * 0.3, ly + size * 0.2, z);
      vent(ctx, ox, oy, lx + size * 0.9, ly + size * 0.8, z);
      cooler(ctx, ox, oy, fx, fy, z, size);
      break;
    default:
      stairhead(ctx, ox, oy, lx, ly - size * 0.4, z, "#b9b4a8");
      aerial(ctx, ox, oy, rx + size, ry + size * 0.5, z, 6);
      skylight(
        ctx,
        ox,
        oy,
        fx - size,
        fy + size * 0.3,
        fx + size,
        fy + size,
        z
      );
  }
}

// Stones to step on, from a door to the edge of the garden
function steppingStones(
  ctx: Ctx,
  ox: number,
  oy: number,
  x: number,
  y: number,
  alongX: boolean,
  count: number
) {
  for (let stone = 0; stone < count; stone++) {
    const at = stone * 0.055;
    const [sx, sy] = alongX ? [x + at, y] : [x, y + at];
    lay(ctx, ox, oy, sx, sy, sx + 0.04, sy + 0.04, "#cfc9bb");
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
  chimneyPot(ctx, ox, oy, x, y, z1);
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
  const flowers = FLOWERS[(color + shape) % FLOWERS.length];
  groundShadow(ctx, ox, oy + HALF_H + 3, 19);

  if (shape === 1) {
    // A long bungalow
    walls(ctx, ox, oy, 0.14, 0.3, 0.86, 0.72, 0, 7, wall);
    windowBand(ctx, ox, oy, "left", 0.22, 0.36, 0.72, 2.5, 5.5, GLASS);
    windowBand(ctx, ox, oy, "left", 0.45, 0.55, 0.72, 0, 5, DOOR);
    windowBand(ctx, ox, oy, "left", 0.64, 0.78, 0.72, 2.5, 5.5, GLASS);
    windowBand(ctx, ox, oy, "right", 0.42, 0.6, 0.86, 2.5, 5.5, GLASS);
    flowerBox(ctx, ox, oy, "left", 0.22, 0.36, 0.72, 2.5, flowers);
    flowerBox(ctx, ox, oy, "left", 0.64, 0.78, 0.72, 2.5, flowers);
    houseGable(ctx, ox, oy, 0.1, 0.26, 0.9, 0.76, 7, 7, roof, wall);
    chimney(ctx, ox, oy, 0.24, 0.58, 10.5, 16);
    extra(() => {
      // A porch over the door, on two posts
      for (const x of [0.43, 0.57]) {
        line(
          ctx,
          ox,
          oy,
          [
            [x, 0.82, 0],
            [x, 0.82, 5.3],
          ],
          "#f3f0e8",
          0.5
        );
      }
      quad(
        ctx,
        ox,
        oy,
        [
          [0.41, 0.72, 6.4],
          [0.59, 0.72, 6.4],
          [0.59, 0.84, 5.3],
          [0.41, 0.84, 5.3],
        ],
        shade(roof, 0.92)
      );
    });
    shrub(ctx, ox, oy, 0.93, 0.6, 0.9);
  } else if (shape === 2) {
    // Two wings in an L
    walls(ctx, ox, oy, 0.16, 0.18, 0.84, 0.54, 0, 8, wall);
    windowBand(ctx, ox, oy, "left", 0.22, 0.36, 0.54, 3, 6, GLASS);
    flowerBox(ctx, ox, oy, "left", 0.22, 0.36, 0.54, 3, flowers);
    if (!look.flatRoofs) {
      gableRoof(ctx, ox, oy, 0.12, 0.14, 0.88, 0.58, 8, 7, roof, wall);
    }
    // Under one flat roof, the walls of both wings line up as well
    const side = look.flatRoofs ? 0.84 : 0.82;
    // A bench in the corner between the wings
    bench(ctx, ox, oy, 0.2, 0.58);
    shrub(ctx, ox, oy, 0.38, 0.62, 0.8, flowers);
    walls(ctx, ox, oy, 0.46, 0.5, side, 0.86, 0, 8, wall);
    windowBand(ctx, ox, oy, "left", 0.56, 0.72, 0.86, 3, 6, GLASS);
    windowBand(ctx, ox, oy, "right", 0.62, 0.72, side, 0, 5, DOOR);
    lamp(ctx, ox, oy, "right", 0.76, side, 4.6);
    steppingStones(ctx, ox, oy, side + 0.045, 0.65, true, 2);
    if (look.flatRoofs) {
      // One slab over both wings, in two parts that share their far edge
      box(ctx, ox, oy, 0.12, 0.14, 0.88, 0.58, 8, 8 + FLAT_ROOF, roof);
      box(ctx, ox, oy, 0.42, 0.5, 0.88, 0.9, 8, 8 + FLAT_ROOF, roof);
    } else {
      gableRoof(ctx, ox, oy, 0.42, 0.46, 0.86, 0.9, 8, 7, roof, wall, false);
    }
  } else if (shape === 3) {
    // A square villa of two floors, under a roof that comes to a point
    walls(ctx, ox, oy, 0.22, 0.22, 0.78, 0.78, 0, 13, wall);
    windowBand(ctx, ox, oy, "left", 0.45, 0.55, 0.78, 0, 5.5, DOOR);
    windowBand(ctx, ox, oy, "left", 0.28, 0.38, 0.78, 2.5, 5.5, GLASS);
    windowBand(ctx, ox, oy, "right", 0.3, 0.44, 0.78, 2.5, 5.5, GLASS);
    windowBand(ctx, ox, oy, "right", 0.56, 0.7, 0.78, 2.5, 5.5, GLASS);
    for (const side of ["left", "right"] as const) {
      windowBand(ctx, ox, oy, side, 0.3, 0.44, 0.78, 8, 11, GLASS);
      windowBand(ctx, ox, oy, side, 0.56, 0.7, 0.78, 8, 11, GLASS);
    }
    // A balcony over the door, and a lamp by it
    balcony(ctx, ox, oy, "left", 0.28, 0.72, 0.78, 7.6);
    lamp(ctx, ox, oy, "left", 0.42, 0.78, 4.6);
    downpipe(ctx, ox, oy, "right", 0.75, 0.78, 0, 13, shade(wall, 0.5));
    houseHip(ctx, ox, oy, 0.17, 0.17, 0.83, 0.83, 13, 9, roof);
    extra(() => chimney(ctx, ox, oy, 0.3, 0.52, 17, 23));
    shrub(ctx, ox, oy, 0.4, 0.84, 0.7, flowers);
    shrub(ctx, ox, oy, 0.6, 0.84, 0.7, flowers);
  } else if (shape === 4) {
    // Two small houses that share a wall
    [0.1, 0.52].forEach((from, index) => {
      const own = look.walls[(color + shape + index) % look.walls.length];
      walls(ctx, ox, oy, from, 0.26, from + 0.38, 0.78, 0, 8, own);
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
      flowerBox(
        ctx,
        ox,
        oy,
        "left",
        from + 0.2,
        from + 0.32,
        0.78,
        2.5,
        FLOWERS[(color + index) % FLOWERS.length]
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
    // A fence between the two front gardens
    fence(ctx, ox, oy, 0.5, 0.8, 0.5, 0.97, "#f3f0e8", 2.2);
    shrub(ctx, ox, oy, 0.4, 0.86, 0.7);
    shrub(ctx, ox, oy, 0.84, 0.86, 0.7, flowers);
  } else if (shape === 5) {
    // A small house at the back of a garden
    walls(ctx, ox, oy, 0.12, 0.12, 0.62, 0.62, 0, 8, wall);
    windowBand(ctx, ox, oy, "left", 0.3, 0.4, 0.62, 0, 5, DOOR);
    extra(() =>
      windowBand(ctx, ox, oy, "left", 0.46, 0.56, 0.62, 2.5, 5.5, GLASS)
    );
    windowBand(ctx, ox, oy, "right", 0.26, 0.46, 0.62, 2.5, 5.5, GLASS);
    flowerBox(ctx, ox, oy, "right", 0.26, 0.46, 0.62, 2.5, flowers);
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
    // Rows of vegetables
    lay(ctx, ox, oy, 0.66, 0.6, 0.86, 0.86, "#7a5a3c");
    for (const x of [0.69, 0.74, 0.79]) {
      lay(ctx, ox, oy, x, 0.62, x + 0.025, 0.84, "#5aa648");
    }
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
    box(ctx, ox, oy, 0.08, 0.9, 0.94, 0.94, 0, 2.5, "#3f8a3a");
    box(ctx, ox, oy, 0.9, 0.08, 0.94, 0.9, 0, 2.5, "#3f8a3a");
  } else {
    walls(ctx, ox, oy, 0.24, 0.24, 0.76, 0.76, 0, 8, wall);
    windowBand(ctx, ox, oy, "left", 0.44, 0.56, 0.76, 0, 5, DOOR);
    extra(() => windowBand(ctx, ox, oy, "left", 0.3, 0.39, 0.76, 3, 6, GLASS));
    windowBand(ctx, ox, oy, "right", 0.36, 0.5, 0.76, 3, 6, GLASS);
    flowerBox(ctx, ox, oy, "right", 0.36, 0.5, 0.76, 3, flowers);
    lamp(ctx, ox, oy, "left", 0.6, 0.76, 4.6);
    downpipe(ctx, ox, oy, "right", 0.73, 0.76, 0, 8, shade(wall, 0.5));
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
    walls(ctx, ox, oy, 0.14, 0.2, 0.86, 0.8, 0, 15, wall);
    band(ctx, ox, oy, 0.14, 0.2, 0.86, 0.8, 7.7, 8.3, "#ece7dc");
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
    flowerBox(ctx, ox, oy, "left", 0.2, 0.34, 0.8, 3, FLOWERS[color % 4]);
    flowerBox(ctx, ox, oy, "left", 0.66, 0.8, 0.8, 3, FLOWERS[(color + 1) % 4]);
    lamp(ctx, ox, oy, "left", 0.57, 0.8, 5);
    for (const along of [0.385, 0.615]) {
      downpipe(ctx, ox, oy, "left", along, 0.8, 0, 15, shade(wall, 0.5));
    }
    houseGable(ctx, ox, oy, 0.1, 0.16, 0.9, 0.84, 15, 8, roof, wall);
    chimney(ctx, ox, oy, 0.26, 0.6, 19, 26);
    chimney(ctx, ox, oy, 0.66, 0.6, 19, 26);
    // Railings along the pavement, with a gap at the door
    fence(ctx, ox, oy, 0.14, 0.91, 0.4, 0.91, "#3a3d42", 2.2);
    fence(ctx, ox, oy, 0.58, 0.91, 0.86, 0.91, "#3a3d42", 2.2);
  } else if (shape === 2) {
    // A block of flats with balconies
    walls(ctx, ox, oy, 0.14, 0.14, 0.86, 0.86, 0, 24, wall);
    for (const z of [3, 10, 17]) {
      windowBand(ctx, ox, oy, "left", 0.2, 0.8, 0.86, z, z + 4, GLASS);
      windowBand(ctx, ox, oy, "right", 0.22, 0.46, 0.86, z, z + 4, GLASS);
      windowBand(ctx, ox, oy, "right", 0.54, 0.78, 0.86, z, z + 4, GLASS);
      if (z > 3) {
        box(ctx, ox, oy, 0.2, 0.86, 0.8, 0.93, z - 1.5, z + 0.5, "#ece7dc");
        railing(
          ctx,
          ox,
          oy,
          [
            [0.2, 0.93, z + 0.5],
            [0.8, 0.93, z + 0.5],
            [0.8, 0.86, z + 0.5],
          ],
          "#3a3d42",
          2,
          0.04
        );
      }
    }
    entrance(ctx, ox, oy, "right", 0.46, 0.54, 0.86, 6.5);
    downpipe(ctx, ox, oy, "right", 0.83, 0.86, 0, 24, shade(wall, 0.5));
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
    deck(ctx, ox, oy, 0.12, 0.12, 0.88, 0.88, 25.5, shade(roof, 0.9));
    plantRoom(ctx, ox, oy, 0.3, 0.3, 0.5, 0.5, 25.5, 29);
    rooftop(ctx, ox, oy, 0.12, 0.12, 0.88, 0.88, 25.5, color + 1);
  } else if (shape === 3) {
    // Two floors at the front, with more flats set back above them
    box(ctx, ox, oy, 0.14, 0.14, 0.86, 0.86, 0, 11, wall, "#b8b2a4");
    for (const side of ["left", "right"] as const) {
      windowBand(ctx, ox, oy, side, 0.2, 0.42, 0.86, 3, 7.5, GLASS);
      windowBand(ctx, ox, oy, side, 0.56, 0.8, 0.86, 3, 7.5, GLASS);
    }
    windowBand(ctx, ox, oy, "left", 0.45, 0.53, 0.86, 0, 6, DOOR);
    lamp(ctx, ox, oy, "left", 0.49, 0.86, 7);
    band(ctx, ox, oy, 0.14, 0.14, 0.86, 0.86, 9.6, 10.2, "#ece7dc");
    const upper = look.walls[(color + shape + 2) % look.walls.length];
    // The roof of the lower floors is a terrace, paved with slabs
    extra(() => {
      for (let at = 0.2; at < 0.86; at += 0.11) {
        line(
          ctx,
          ox,
          oy,
          [
            [at, 0.64, 11],
            [at, 0.86, 11],
          ],
          "#a59f91",
          0.25
        );
        line(
          ctx,
          ox,
          oy,
          [
            [0.64, Math.min(at, 0.64), 11],
            [0.86, Math.min(at, 0.64), 11],
          ],
          "#a59f91",
          0.25
        );
      }
    });
    walls(ctx, ox, oy, 0.14, 0.14, 0.64, 0.64, 11, 23, upper, shade(roof, 0.9));
    for (const z of [13.5, 18.5]) {
      windowBand(ctx, ox, oy, "left", 0.2, 0.58, 0.64, z, z + 3, GLASS);
      windowBand(ctx, ox, oy, "right", 0.2, 0.58, 0.64, z, z + 3, GLASS);
    }
    deck(ctx, ox, oy, 0.14, 0.14, 0.64, 0.64, 23, shade(roof, 0.9));
    rooftop(ctx, ox, oy, 0.14, 0.14, 0.64, 0.64, 23, color + 2);
    extra(() => {
      // Tubs of plants on the terrace, and a table under a parasol
      cylinder(ctx, ox, oy, 0.24, 0.76, 0.035, 11, 13.5, "#4f9a3f");
      cylinder(ctx, ox, oy, 0.76, 0.26, 0.035, 11, 13.5, "#4f9a3f");
      cylinder(ctx, ox, oy, 0.5, 0.76, 0.03, 11, 12.6, "#e9e7df");
      line(
        ctx,
        ox,
        oy,
        [
          [0.5, 0.76, 12.6],
          [0.5, 0.76, 15.5],
        ],
        "#6f757c",
        0.3
      );
      coneCap(ctx, ox, oy, 0.5, 0.76, 0.07, 15, 2.2, FLOWERS[color % 4]);
    });
    cylinder(ctx, ox, oy, 0.76, 0.76, 0.045, 11, 14.5, "#4f9a3f");
    railing(ctx, ox, oy, [
      [0.14, 0.86, 11],
      [0.86, 0.86, 11],
      [0.86, 0.14, 11],
    ]);
  } else if (shape === 4) {
    // An older block, with rooms under a steep roof
    walls(ctx, ox, oy, 0.16, 0.16, 0.84, 0.84, 0, 14, wall);
    band(ctx, ox, oy, 0.16, 0.16, 0.84, 0.84, 6.8, 7.4, "#ece7dc");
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
    tiles(
      ctx,
      ox,
      oy,
      [0.14, 0.86, 14],
      [0.86, 0.86, 14],
      [0.26, 0.74, 21],
      [0.74, 0.74, 21],
      roof
    );
    tiles(
      ctx,
      ox,
      oy,
      [0.86, 0.86, 14],
      [0.86, 0.14, 14],
      [0.74, 0.74, 21],
      [0.74, 0.26, 21],
      shade(roof, 0.75)
    );
    deck(ctx, ox, oy, 0.26, 0.26, 0.74, 0.74, 21, shade(roof, 1.12), 0.02);
    extra(() => {
      chimney(ctx, ox, oy, 0.34, 0.44, 21, 25.5);
      chimney(ctx, ox, oy, 0.62, 0.44, 21, 25.5);
      windowBand(ctx, ox, oy, "left", 0.355, 0.425, 0.84, 0, 5.5, DOOR);
    });
    lamp(ctx, ox, oy, "left", 0.39, 0.84, 6.6);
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
      // The window in each of them
      panel(
        ctx,
        ox,
        oy,
        "left",
        from + 0.02,
        from + 0.08,
        0.81,
        16,
        18,
        "#5d7f9c"
      );
      panel(
        ctx,
        ox,
        oy,
        "right",
        from + 0.02,
        from + 0.08,
        0.81,
        16,
        18,
        "#4c6a85"
      );
      for (const side of ["left", "right"] as const) {
        const mid = from + 0.05;
        line(
          ctx,
          ox,
          oy,
          side === "left"
            ? [
                [mid, 0.81, 16],
                [mid, 0.81, 18],
              ]
            : [
                [0.81, mid, 16],
                [0.81, mid, 18],
              ],
          "#f3f0e8",
          0.3
        );
      }
    }
  } else {
    walls(ctx, ox, oy, 0.16, 0.16, 0.84, 0.84, 0, 18, wall, shade(roof, 0.9));
    band(ctx, ox, oy, 0.16, 0.16, 0.84, 0.84, 9, 9.6, "#ece7dc");
    for (const z of [4, 11]) {
      for (const side of ["left", "right"] as const) {
        windowBand(ctx, ox, oy, side, 0.24, 0.42, 0.84, z, z + 4, GLASS);
        windowBand(ctx, ox, oy, side, 0.56, 0.74, 0.84, z, z + 4, GLASS);
      }
    }
    entrance(ctx, ox, oy, "left", 0.44, 0.54, 0.84, 6);
    downpipe(ctx, ox, oy, "right", 0.81, 0.84, 0, 18, shade(wall, 0.5));
    box(ctx, ox, oy, 0.14, 0.14, 0.86, 0.86, 18, 19.5, shade(roof, 1.05));
    deck(ctx, ox, oy, 0.14, 0.14, 0.86, 0.86, 19.5, shade(roof, 1.05));
    rooftop(ctx, ox, oy, 0.14, 0.14, 0.86, 0.86, 19.5, color + 4);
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
    extra(() => {
      // Shop windows between the piers, at the foot of it
      for (const side of ["left", "right"] as const) {
        for (const from of [0.2, 0.37, 0.54, 0.71]) {
          windowBand(ctx, ox, oy, side, from, from + 0.09, 0.86, 1.5, 6, GLASS);
        }
      }
    });
    band(ctx, ox, oy, 0.14, 0.14, 0.86, 0.86, 6.7, 7.4, shade(stone, 1.12));
    entrance(ctx, ox, oy, "left", 0.44, 0.56, 0.86, 5.6, shade(stone, 0.6));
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
    band(
      ctx,
      ox,
      oy,
      0.11,
      0.11,
      0.89,
      0.89,
      height + 1.9,
      height + 2.5,
      "#f3f0e8"
    );
    deck(ctx, ox, oy, 0.11, 0.11, 0.89, 0.89, height + 2.5, shade(stone, 0.8));
    rooftop(ctx, ox, oy, 0.11, 0.11, 0.89, 0.89, height + 2.5, color);
    flag(ctx, ox, oy, 0.8, 0.8, height + 2.5, 8, "#c0392b");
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
    deck(ctx, ox, oy, 0.14, 0.14, 0.86, 0.56, height + 6, shade(wall, 1.2));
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
    entrance(ctx, ox, oy, "left", 0.46, 0.6, 0.86, 5.6);
    deck(ctx, ox, oy, 0.2, 0.56, 0.86, 0.86, 11, "#aab3bd");
    skylight(ctx, ox, oy, 0.3, 0.63, 0.5, 0.78, 11);
    skylight(ctx, ox, oy, 0.56, 0.63, 0.76, 0.78, 11);
    plantRoom(ctx, ox, oy, 0.3, 0.24, 0.5, 0.44, height + 6, height + 9);
    cooler(ctx, ox, oy, 0.62, 0.26, height + 6, 0.09);
    dish(ctx, ox, oy, 0.24, 0.48, height + 6);
    aerial(ctx, ox, oy, 0.78, 0.48, height + 6, 6);
  } else {
    box(ctx, ox, oy, 0.14, 0.14, 0.86, 0.86, 0, height, wall, shade(wall, 1.2));
    for (let z = 4; z + 4 < height; z += 6.5) {
      windowBand(ctx, ox, oy, "left", 0.2, 0.8, 0.86, z, z + 3.5, GLASS);
      windowBand(ctx, ox, oy, "right", 0.2, 0.8, 0.86, z, z + 3.5, GLASS);
    }
    entrance(ctx, ox, oy, "left", 0.42, 0.58, 0.86, 6.5);
    band(
      ctx,
      ox,
      oy,
      0.14,
      0.14,
      0.86,
      0.86,
      height - 1,
      height,
      shade(wall, 1.1)
    );
    deck(ctx, ox, oy, 0.14, 0.14, 0.86, 0.86, height, shade(wall, 1.2));
    plantRoom(ctx, ox, oy, 0.4, 0.4, 0.62, 0.62, height, height + 4);
    rooftop(ctx, ox, oy, 0.14, 0.14, 0.86, 0.86, height, color + 2);
  }
}

// A row of windows from one end of a wall to the other. Glass of the usual
// color is drawn as windows. Glass of any other color is the wall of a
// tower, and gets the bars between its panes here, a few blinds that are
// down, and lights behind some of it when it is dark.
function ribbon(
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
  windowBand(ctx, ox, oy, side, from, to, at, z0, z1, color);
  if (color === GLASS) {
    return;
  }
  extra(() => {
    const { lights } = currentTheme();
    const count = Math.max(2, Math.round((to - from) / 0.045));
    const wide = (to - from) / count;
    for (let pane = 0; pane < count; pane++) {
      const a = from + pane * wide;
      const room = Math.floor(pane / 3);
      const chance = Math.floor(room * 31 + at * 57 + z0 * 13 + from * 97) % 7;
      if (lights && chance < 3) {
        panel(ctx, ox, oy, side, a, a + wide, at, z0, z1, lights);
      } else if (chance === 5 && pane % 3 === 1) {
        panel(
          ctx,
          ox,
          oy,
          side,
          a,
          a + wide,
          at,
          (z0 + z1) / 2,
          z1,
          shade(color, 0.86)
        );
      }
    }
    seams(
      ctx,
      ox,
      oy,
      side,
      from,
      to,
      at,
      z0,
      z1,
      shade(color, 0.68),
      wide,
      0.25
    );
    panel(ctx, ox, oy, side, from, to, at, z1 - 0.3, z1, shade(color, 0.6));
  });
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
    ribbon(ctx, ox, oy, "left", x0 + 0.04, x1 - 0.04, y1, z, z + 3, color);
    ribbon(ctx, ox, oy, "right", y0 + 0.04, y1 - 0.04, x1, z, z + 3, color);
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
    ribbon(ctx, ox, oy, "left", from + 0.05, to - 0.05, to, z, z + 3, color);
    ribbon(ctx, ox, oy, "right", from + 0.05, to - 0.05, to, z, z + 3, color);
  }
}

// The foot of a tower: shop windows all the way around it, and the way in
function foot(
  ctx: Ctx,
  ox: number,
  oy: number,
  from: number,
  to: number,
  height: number,
  windows = true
) {
  if (windows) {
    extra(() => {
      for (const side of ["left", "right"] as const) {
        windowBand(
          ctx,
          ox,
          oy,
          side,
          from + 0.08,
          to - 0.08,
          to,
          1.5,
          height - 1.5,
          GLASS
        );
      }
    });
  }
  band(ctx, ox, oy, from, from, to, to, height - 0.8, height, "#f3f0e8");
  entrance(ctx, ox, oy, "left", 0.42, 0.58, to, height - 1.4);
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
      staves(
        ctx,
        ox,
        oy,
        0.5,
        0.5,
        radius,
        glassFrom,
        glassTo,
        shade(glass, 0.7),
        Math.round(radius * 60),
        0.25
      );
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
    foot(ctx, ox, oy, 0.12, 0.88, 7, false);
    roundFloors(ctx, ox, oy, 0.33, 7, height, wall, GLASS);
    cooler(ctx, ox, oy, 0.14, 0.76, 7, 0.08);
    cooler(ctx, ox, oy, 0.76, 0.14, 7, 0.08);
    vent(ctx, ox, oy, 0.82, 0.82, 7);
    cylinder(ctx, ox, oy, 0.5, 0.5, 0.33, height, height + 2, wall);
    cylinder(ctx, ox, oy, 0.5, 0.5, 0.12, height + 2, height + 6, "#8f98a3");
    hoops(ctx, ox, oy, 0.5, 0.5, 0.12, [height + 3.3, height + 4.6], "#6f757c");
    crownRail(ctx, ox, oy, 0.5, 0.5, 0.31, height + 2);
    aerial(ctx, ox, oy, 0.5, 0.5, height + 6, 7);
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
    deck(ctx, ox, oy, 0.14, 0.14, 0.54, 0.54, height + 8, shade(wall, 1.15));
    plantRoom(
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
    rooftop(ctx, ox, oy, 0.14, 0.14, 0.54, 0.54, height + 8, color * 2);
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
    deck(ctx, ox, oy, 0.48, 0.48, 0.86, 0.86, height - 12, shade(other, 1.15));
    plantRoom(
      ctx,
      ox,
      oy,
      0.6,
      0.6,
      0.74,
      0.74,
      height - 12,
      height - 9,
      "#a9b1ba"
    );
    rooftop(ctx, ox, oy, 0.48, 0.48, 0.86, 0.86, height - 12, color * 2 + 2);
    foot(ctx, ox, oy, 0.1, 0.9, 6);
  } else if (shape === 3) {
    // A wide slab with a low wing in front
    const h = 50 + (color % 3) * 5;
    box(ctx, ox, oy, 0.1, 0.1, 0.9, 0.9, 0, 6, shade(wall, 0.8));
    box(ctx, ox, oy, 0.14, 0.3, 0.86, 0.7, 6, h, wall, shade(wall, 1.12));
    for (let z = 10; z + 4 <= h; z += 6) {
      windowBand(ctx, ox, oy, "left", 0.2, 0.8, 0.7, z, z + 3, GLASS);
      windowBand(ctx, ox, oy, "right", 0.35, 0.65, 0.86, z, z + 3, GLASS);
    }
    deck(ctx, ox, oy, 0.14, 0.3, 0.86, 0.7, h, shade(wall, 1.12));
    rooftop(ctx, ox, oy, 0.14, 0.3, 0.86, 0.7, h, color);
    cooler(ctx, ox, oy, 0.42, 0.42, h, 0.1);
    extra(() => {
      for (const side of ["left", "right"] as const) {
        windowBand(ctx, ox, oy, side, 0.14, 0.2, 0.9, 1.5, 4.5, GLASS);
        windowBand(ctx, ox, oy, side, 0.8, 0.86, 0.9, 1.5, 4.5, GLASS);
      }
    });
    box(ctx, ox, oy, 0.22, 0.58, 0.78, 0.88, 0, 22, shade(wall, 0.92), GLASS);
    // The bars of the glass roof over the hall
    extra(() => {
      for (let x = 0.29; x < 0.78; x += 0.07) {
        line(
          ctx,
          ox,
          oy,
          [
            [x, 0.58, 22],
            [x, 0.88, 22],
          ],
          "#dfe6ec",
          0.3
        );
      }
      line(
        ctx,
        ox,
        oy,
        [
          [0.22, 0.73, 22],
          [0.78, 0.73, 22],
        ],
        "#dfe6ec",
        0.3
      );
    });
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
    seams(ctx, ox, oy, "left", 0.3, 0.7, 0.88, 4, 18, "#dfe6ec", 0.05, 0.3);
    seams(ctx, ox, oy, "right", 0.62, 0.84, 0.78, 4, 18, "#b9c2ca", 0.055, 0.3);
    courses(ctx, ox, oy, "left", 0.3, 0.7, 0.88, 4, 18, "#dfe6ec", 4.67, 0.3);
    courses(
      ctx,
      ox,
      oy,
      "right",
      0.62,
      0.84,
      0.78,
      4,
      18,
      "#b9c2ca",
      4.67,
      0.3
    );
    entrance(ctx, ox, oy, "left", 0.43, 0.57, 0.88, 5);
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
    foot(ctx, ox, oy, 0.1, 0.9, 6);
    // A rail around every step of it
    railing(ctx, ox, oy, [
      [0.14, 0.86, h3],
      [0.86, 0.86, h3],
      [0.86, 0.14, h3],
    ]);
    railing(ctx, ox, oy, [
      [0.22, 0.78, h2],
      [0.78, 0.78, h2],
      [0.78, 0.22, h2],
    ]);
    box(ctx, ox, oy, 0.28, 0.28, 0.72, 0.72, h1, h1 + 2, "#8f98a3");
    cooler(ctx, ox, oy, 0.32, 0.56, h1 + 2, 0.09);
    aerial(ctx, ox, oy, 0.4, 0.36, h1 + 2, 7);
    box(ctx, ox, oy, 0.58, 0.58, 0.68, 0.68, h1 + 2, h1 + 8, "#6b7a88");
    cylinder(ctx, ox, oy, 0.63, 0.63, 0.07, h1 + 8, h1 + 10, "#6b7a88");
    ladder(ctx, ox, oy, 0.63, 0.68, h1 + 2, h1 + 8);
    hoops(ctx, ox, oy, 0.63, 0.63, 0.07, [h1 + 9], "#3a3d42", 0.3);
  } else if (shape === 5) {
    // A tall block with a lower one in front of it, and plants on both roofs
    const tall = 58 + (color % 3) * 6;
    const low = 34 + (color % 3) * 4;
    box(ctx, ox, oy, 0.1, 0.1, 0.9, 0.9, 0, 6, shade(wall, 0.8));
    box(ctx, ox, oy, 0.14, 0.14, 0.52, 0.52, 6, tall, wall, shade(wall, 1.15));
    floors(ctx, ox, oy, 0.14, 0.52, 6, tall, GLASS);
    box(ctx, ox, oy, 0.14, 0.14, 0.48, 0.48, tall, tall + 3, "#8f98a3");
    deck(ctx, ox, oy, 0.14, 0.14, 0.48, 0.48, tall + 3, "#8f98a3", 0.02);
    cylinder(ctx, ox, oy, 0.31, 0.31, 0.05, tall + 3, tall + 5, "#4f9a3f");
    extra(() => {
      cylinder(ctx, ox, oy, 0.2, 0.42, 0.03, tall + 3, tall + 4.6, "#5a9a48");
      cylinder(ctx, ox, oy, 0.42, 0.2, 0.03, tall + 3, tall + 4.6, "#5a9a48");
    });
    cooler(ctx, ox, oy, 0.36, 0.38, tall + 3, 0.07);
    box(ctx, ox, oy, 0.46, 0.46, 0.86, 0.86, 6, low, wall, shade(wall, 1.08));
    windowBand(ctx, ox, oy, "left", 0.52, 0.8, 0.86, 15, low - 2, GLASS);
    windowBand(ctx, ox, oy, "right", 0.52, 0.8, 0.86, 10, low - 2, GLASS);
    windowBand(ctx, ox, oy, "left", 0.58, 0.68, 0.86, 6, 12, DOOR);
    box(ctx, ox, oy, 0.5, 0.5, 0.82, 0.82, low, low + 2.5, "#8f98a3");
    deck(ctx, ox, oy, 0.5, 0.5, 0.82, 0.82, low + 2.5, "#8f98a3", 0.02);
    cylinder(ctx, ox, oy, 0.66, 0.66, 0.04, low + 2.5, low + 4.5, "#5a9a48");
    extra(() => {
      // A garden on the roof: beds, tubs and a bench
      box(ctx, ox, oy, 0.53, 0.72, 0.62, 0.79, low + 2.5, low + 3.3, "#4f9a3f");
      box(ctx, ox, oy, 0.72, 0.53, 0.79, 0.62, low + 2.5, low + 3.3, "#4f9a3f");
      cylinder(ctx, ox, oy, 0.76, 0.76, 0.025, low + 2.5, low + 4, "#5a9a48");
    });
    railing(ctx, ox, oy, [
      [0.5, 0.82, low + 2.5],
      [0.82, 0.82, low + 2.5],
      [0.82, 0.5, low + 2.5],
    ]);
    foot(ctx, ox, oy, 0.1, 0.9, 6);
  } else if (shape === 6) {
    // A brick apartment tower with balconies
    const h = 52 + (color % 3) * 7;
    box(ctx, ox, oy, 0.12, 0.12, 0.88, 0.88, 0, 7, shade(wall, 0.8));
    box(ctx, ox, oy, 0.16, 0.16, 0.84, 0.84, 7, h, BRICK, shade(BRICK, 1.08));
    bricks(ctx, ox, oy, "left", 0.16, 0.84, 0.84, 7, h, shade(BRICK, 0.84));
    bricks(ctx, ox, oy, "right", 0.16, 0.84, 0.84, 7, h, shade(BRICK, 0.8));
    foot(ctx, ox, oy, 0.12, 0.88, 7);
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
        railing(
          ctx,
          ox,
          oy,
          [
            [0.2, 0.9, z],
            [0.8, 0.9, z],
            [0.8, 0.84, z],
          ],
          "#3a3d42",
          1.9,
          0.04
        );
      }
    }
    if (color % 2 === 0) {
      gableRoof(ctx, ox, oy, 0.14, 0.14, 0.86, 0.86, h, 8, "#6f6b66", BRICK);
      chimney(ctx, ox, oy, 0.28, 0.58, h + 5, h + 11);
    } else {
      box(ctx, ox, oy, 0.3, 0.3, 0.7, 0.7, h, h + 10, wall, shade(wall, 1.1));
      floors(ctx, ox, oy, 0.3, 0.7, h, h + 10, GLASS);
      box(ctx, ox, oy, 0.36, 0.36, 0.64, 0.64, h + 10, h + 12, "#8f98a3");
      vent(ctx, ox, oy, 0.44, 0.56, h + 12);
      vent(ctx, ox, oy, 0.56, 0.44, h + 12);
      railing(ctx, ox, oy, [
        [0.16, 0.84, h],
        [0.84, 0.84, h],
        [0.84, 0.16, h],
      ]);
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
    staves(ctx, ox, oy, 0.5, 0.5, 0.38, h + 2, h + 6, "#dfe6ec", 22, 0.3);
    hoops(ctx, ox, oy, 0.5, 0.5, 0.38, [h - 1], shade(wall, 0.7), 0.4);
    crownRail(ctx, ox, oy, 0.5, 0.5, 0.36, h + 6);
    cylinder(ctx, ox, oy, 0.5, 0.5, 0.2, h + 6, h + 8, wall);
    plantRoom(ctx, ox, oy, 0.42, 0.42, 0.58, 0.58, h + 8, h + 12);
    aerial(ctx, ox, oy, 0.5, 0.5, h + 12, 6);
    foot(ctx, ox, oy, 0.12, 0.88, 7);
  } else if (shape === 8) {
    // A block with a stepped roof and a billboard
    const h = 54 + (color % 3) * 5;
    box(ctx, ox, oy, 0.12, 0.12, 0.88, 0.88, 0, 7, shade(wall, 0.8));
    box(ctx, ox, oy, 0.18, 0.18, 0.82, 0.82, 7, h, wall, shade(wall, 1.15));
    floors(ctx, ox, oy, 0.18, 0.82, 7, h, GLASS);
    box(ctx, ox, oy, 0.2, 0.2, 0.8, 0.8, h, h + 3, "#8f98a3");
    box(ctx, ox, oy, 0.26, 0.26, 0.74, 0.74, h + 3, h + 5, shade(wall, 0.95));
    box(ctx, ox, oy, 0.32, 0.38, 0.68, 0.72, h + 5, h + 7, shade(wall, 0.88));
    foot(ctx, ox, oy, 0.12, 0.88, 7);
    vent(ctx, ox, oy, 0.24, 0.74, h + 3);
    vent(ctx, ox, oy, 0.74, 0.24, h + 3);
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
    // What the sign says, and the lamps that light it
    signboard(
      ctx,
      ox,
      oy,
      "left",
      0.33,
      0.67,
      0.54,
      h + 8.5,
      h + 13.5,
      sign,
      "#f4f1ea"
    );
    for (const x of [0.36, 0.5, 0.64]) {
      line(
        ctx,
        ox,
        oy,
        [
          [x, 0.54, h + 15],
          [x, 0.6, h + 16],
        ],
        "#3a3d42",
        0.3
      );
    }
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
    foot(ctx, ox, oy, 0.12, 0.88, 7, false);
    deck(ctx, ox, oy, 0.18, 0.18, 0.82, 0.82, height, shade(wall, 1.15));
    plantRoom(ctx, ox, oy, 0.34, 0.34, 0.6, 0.6, height, height + 5, "#8f98a3");
    plantRoom(ctx, ox, oy, 0.62, 0.4, 0.72, 0.5, height, height + 3, "#a9b1ba");
    rooftop(ctx, ox, oy, 0.18, 0.18, 0.82, 0.82, height, color + 1);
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
  // Rings around it, and a dish or two
  for (let z = z0 + 4; z < z1 - 2; z += 4) {
    line(
      ctx,
      ox,
      oy,
      [
        [0.47, 0.53, z],
        [0.53, 0.53, z],
        [0.53, 0.47, z],
      ],
      "#8d9399",
      0.5
    );
  }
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
  ribbon(ctx, ox, oy, "left", 0.18, 0.82, 0.9, 2, 8, shade(glass, 0.8));
  ribbon(ctx, ox, oy, "right", 0.18, 0.82, 0.9, 2, 8, shade(glass, 0.8));
  band(ctx, ox, oy, 0.1, 0.1, 0.9, 0.9, 9, 10, shade(frame, 0.86));
  entrance(ctx, ox, oy, "left", 0.4, 0.6, 0.9, 7.4, shade(glass, 0.6));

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
      // Piers of stone all the way up every step, and a ledge on top
      const span = 1 - inset * 2;
      for (const part of [0.27, 0.5, 0.73]) {
        const edge = inset + span * part - 0.012;
        band(
          ctx,
          ox,
          oy,
          edge,
          edge,
          edge + 0.024,
          edge + 0.024,
          from,
          to,
          frame
        );
      }
      band(
        ctx,
        ox,
        oy,
        inset,
        inset,
        1 - inset,
        1 - inset,
        to - 1.2,
        to,
        shade(frame, 1.1)
      );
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
    staves(ctx, ox, oy, 0.5, 0.5, 0.36, 10, crown - 8, shade(glass, 0.82), 20);
    for (let z = 14; z < crown - 10; z += 11) {
      hoops(ctx, ox, oy, 0.5, 0.5, 0.36, [z], shade(glass, 0.82), 0.3);
    }
    cylinder(ctx, ox, oy, 0.5, 0.5, 0.36, crown - 8, crown - 6, frame);
    crownRail(ctx, ox, oy, 0.5, 0.5, 0.34, crown - 6);
    cylinder(ctx, ox, oy, 0.5, 0.5, 0.2, crown - 6, crown, glass, frame);
    staves(ctx, ox, oy, 0.5, 0.5, 0.2, crown - 6, crown, shade(glass, 0.7), 10);
    mast(ctx, ox, oy, crown, crown + 14);
  } else if (shape === 3) {
    // Twin towers side by side, with a bridge between them high up
    const tall = 108 + (color % 3) * 5;
    const short = tall - 12;
    const bridge = Math.round(short * 0.7);
    const lit = shade(glass, 1.35);
    box(ctx, ox, oy, 0.14, 0.3, 0.44, 0.7, 10, tall, shade(glass, 0.88), frame);
    slabFloors(ctx, ox, oy, 0.14, 0.3, 0.44, 0.7, 10, tall, lit);
    deck(ctx, ox, oy, 0.14, 0.3, 0.44, 0.7, tall, frame);
    plantRoom(ctx, ox, oy, 0.22, 0.42, 0.36, 0.58, tall, tall + 3, "#8f98a3");
    vent(ctx, ox, oy, 0.2, 0.64, tall);
    cooler(ctx, ox, oy, 0.3, 0.6, tall, 0.07);
    box(ctx, ox, oy, 0.44, 0.42, 0.56, 0.58, bridge, bridge + 5, frame);
    ribbon(ctx, ox, oy, "left", 0.45, 0.55, 0.58, bridge + 1, bridge + 4, lit);
    box(ctx, ox, oy, 0.56, 0.3, 0.86, 0.7, 10, short, glass, frame);
    slabFloors(ctx, ox, oy, 0.56, 0.3, 0.86, 0.7, 10, short, lit);
    deck(ctx, ox, oy, 0.56, 0.3, 0.86, 0.7, short, frame);
    plantRoom(ctx, ox, oy, 0.64, 0.42, 0.78, 0.58, short, short + 3, "#8f98a3");
    dish(ctx, ox, oy, 0.62, 0.64, short);
    cooler(ctx, ox, oy, 0.72, 0.6, short, 0.07);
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
    hoops(ctx, ox, oy, 0.5, 0.5, 0.38, [15.5, 21, 26.5], shade(frame, 0.72));
    staves(ctx, ox, oy, 0.5, 0.5, 0.38, 10, 32, shade(frame, 0.8), 12);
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
    staves(ctx, ox, oy, 0.5, 0.5, 0.44, mid + 12, mid + 14, "#f3f0e8", 26);
    cylinder(ctx, ox, oy, 0.5, 0.5, 0.36, mid + 14, mid + 18, glass, frame);
    staves(
      ctx,
      ox,
      oy,
      0.5,
      0.5,
      0.36,
      mid + 14,
      mid + 18,
      shade(glass, 0.7),
      18
    );
    crownRail(ctx, ox, oy, 0.5, 0.5, 0.33, mid + 18);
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
    // Every buttress ends in a cap
    for (const [x, y] of [
      [0.74, 0.18],
      [0.18, 0.74],
      [0.74, 0.74],
    ]) {
      band(
        ctx,
        ox,
        oy,
        x,
        y,
        x + 0.08,
        y + 0.08,
        top - 20,
        top - 18,
        "#f3f0e8"
      );
    }
    const crown = top + 14;
    box(ctx, ox, oy, 0.3, 0.3, 0.7, 0.7, top, top + 5, frame);
    for (const [inset, from, to] of [
      [0.3, top, top + 5],
      [0.34, top + 5, top + 9],
      [0.38, top + 9, crown],
    ]) {
      // Fins up the sides of the crown
      seams(
        ctx,
        ox,
        oy,
        "left",
        inset,
        1 - inset,
        1 - inset,
        from,
        to,
        shade(frame, 0.62),
        0.04,
        0.35
      );
      seams(
        ctx,
        ox,
        oy,
        "right",
        inset,
        1 - inset,
        1 - inset,
        from,
        to,
        shade(frame, 0.5),
        0.04,
        0.35
      );
    }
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
    railing(ctx, ox, oy, [
      [0.18, 0.82, shaft],
      [0.82, 0.82, shaft],
      [0.82, 0.18, shaft],
    ]);
    plantRoom(ctx, ox, oy, 0.42, 0.42, 0.58, 0.58, crown, crown + 4, "#8f98a3");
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
  wares(ctx, ox, oy, "left", 0.2, 0.42, 0.86, 1.9);
  wares(ctx, ox, oy, "left", 0.6, 0.8, 0.86, 1.9);
  wares(ctx, ox, oy, "right", 0.2, 0.8, 0.86, 1.9);
  // The names of the shops, over their awnings
  for (const side of ["left", "right"] as const) {
    for (const from of [0.18, 0.5]) {
      signboard(
        ctx,
        ox,
        oy,
        side,
        from,
        from + 0.3,
        0.86,
        11.5,
        13.6,
        shade(awning, from < 0.4 ? 0.8 : 0.62),
        "#f4f1ea"
      );
    }
  }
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
  // The hem of the awnings
  line(
    ctx,
    ox,
    oy,
    [
      [0.14, 1, 8],
      [0.86, 1, 8],
    ],
    shade(awning, 0.7),
    0.6
  );
  line(
    ctx,
    ox,
    oy,
    [
      [1, 0.14, 8],
      [1, 0.86, 8],
    ],
    shade(awning, 0.56),
    0.6
  );
  deck(ctx, ox, oy, 0.14, 0.14, 0.86, 0.86, 15.5, "#b9b4a8");
  plantRoom(ctx, ox, oy, 0.5, 0.3, 0.74, 0.54, 15.5, 18.5, "#8f98a3");
  rooftop(ctx, ox, oy, 0.14, 0.14, 0.86, 0.86, 15.5, color);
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
    walls(ctx, ox, oy, 0.26, 0.3, 0.76, 0.72, 0, 9, wall, "#b9b4a8");
    windowBand(ctx, ox, oy, "left", 0.31, 0.52, 0.72, 2, 6.5, GLASS);
    windowBand(ctx, ox, oy, "left", 0.58, 0.69, 0.72, 0, 6.5, DOOR);
    windowBand(ctx, ox, oy, "right", 0.36, 0.66, 0.76, 2, 6.5, GLASS);
    wares(ctx, ox, oy, "left", 0.31, 0.52, 0.72, 2.4);
    wares(ctx, ox, oy, "right", 0.36, 0.66, 0.76, 2.4);
    lamp(ctx, ox, oy, "left", 0.72, 0.72, 5.6);
    box(ctx, ox, oy, 0.24, 0.28, 0.78, 0.74, 9, 10.5, shade(wall, 0.9));
    deck(ctx, ox, oy, 0.24, 0.28, 0.78, 0.74, 10.5, shade(wall, 0.9));
    cooler(ctx, ox, oy, 0.56, 0.36, 10.5, 0.09);
    vent(ctx, ox, oy, 0.36, 0.44, 10.5);
    shade4(0.29, 0.54, 0.72, 8.5);
    // The sign stands on the roof, along the front
    box(ctx, ox, oy, 0.3, 0.66, 0.72, 0.7, 10.5, 15.5, awning);
    windowBand(ctx, ox, oy, "left", 0.34, 0.68, 0.7, 11.7, 14.3, cloth);
    signboard(ctx, ox, oy, "left", 0.34, 0.68, 0.7, 11.7, 14.3, cloth, awning);
    // Crates of fruit by the door
    box(ctx, ox, oy, 0.72, 0.76, 0.8, 0.84, 0, 2, "#a67c52", "#d9534f");
    box(ctx, ox, oy, 0.62, 0.78, 0.7, 0.86, 0, 2, "#a67c52", "#e0a030");
    return;
  }

  groundShadow(ctx, ox, oy + HALF_H + 3, 17);
  walls(ctx, ox, oy, 0.24, 0.24, 0.78, 0.78, 0, 16, wall);
  windowBand(ctx, ox, oy, "left", 0.29, 0.5, 0.78, 1.5, 6.5, GLASS);
  windowBand(ctx, ox, oy, "left", 0.57, 0.69, 0.78, 0, 6.5, DOOR);
  windowBand(ctx, ox, oy, "right", 0.3, 0.72, 0.78, 1.5, 6.5, GLASS);
  wares(ctx, ox, oy, "left", 0.29, 0.5, 0.78, 1.9);
  wares(ctx, ox, oy, "right", 0.3, 0.72, 0.78, 1.9);
  // Its name, in a band over the windows on both sides
  windowBand(ctx, ox, oy, "left", 0.24, 0.78, 0.78, 7.5, 9.5, awning);
  windowBand(ctx, ox, oy, "right", 0.24, 0.78, 0.78, 7.5, 9.5, awning);
  signboard(ctx, ox, oy, "left", 0.55, 0.76, 0.78, 7.7, 9.3, awning, cloth);
  signboard(ctx, ox, oy, "right", 0.3, 0.72, 0.78, 7.7, 9.3, awning, cloth);
  for (const from of [0.32, 0.58]) {
    windowBand(ctx, ox, oy, "left", from, from + 0.12, 0.78, 11, 14.5, GLASS);
    windowBand(ctx, ox, oy, "right", from, from + 0.12, 0.78, 11, 14.5, GLASS);
  }
  flowerBox(ctx, ox, oy, "left", 0.58, 0.7, 0.78, 11, FLOWERS[color % 4]);
  flowerBox(
    ctx,
    ox,
    oy,
    "right",
    0.32,
    0.44,
    0.78,
    11,
    FLOWERS[(color + 1) % 4]
  );
  lamp(ctx, ox, oy, "left", 0.73, 0.78, 5.4);
  downpipe(ctx, ox, oy, "right", 0.755, 0.78, 0, 16, shade(wall, 0.5));
  shade4(0.27, 0.52, 0.78, 7.5);
  houseHip(ctx, ox, oy, 0.2, 0.2, 0.82, 0.82, 16, 8, roof);
  chimney(ctx, ox, oy, 0.34, 0.56, 19, 25);
  extra(() => {
    // Crates of fruit on the pavement, and a tub of flowers
    box(ctx, ox, oy, 0.82, 0.36, 0.9, 0.44, 0, 2, "#a67c52", "#d9534f");
    box(ctx, ox, oy, 0.82, 0.48, 0.9, 0.56, 0, 2, "#a67c52", "#e0a030");
    box(ctx, ox, oy, 0.82, 0.6, 0.9, 0.68, 0, 2, "#a67c52", "#4f9a3f");
  });
  shrub(ctx, ox, oy, 0.74, 0.86, 0.7, FLOWERS[(color + 2) % 4]);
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
      // The names of the shops on that floor, and what they sell
      for (const from of [0.13, 0.3, 0.47]) {
        signboard(
          ctx,
          ox,
          oy,
          side,
          from,
          from + 0.13,
          far,
          z + 6.6,
          z + 7.6,
          accent,
          "#f4f1ea"
        );
        panel(
          ctx,
          ox,
          oy,
          side,
          from + 0.14,
          from + 0.155,
          far,
          z + 1,
          z + 6.5,
          shade(wall, side === "left" ? 0.84 : 0.66)
        );
      }
      wares(ctx, ox, oy, side, 0.13, 0.6, far, z + 1.8);
    }
  }
  // The doors, under a canopy
  windowBand(ctx, ox, oy, "left", 0.27, 0.45, far, 0, 5.8, "#3c4650");
  doors(ctx, ox, oy, "left", 0.27, 0.45, far, 5.8);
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
  deck(ctx, ox, oy, near + 0.03, near + 0.03, far, far, top, "#b9b4a8", 0.02);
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
  signboard(
    ctx,
    ox,
    oy,
    "left",
    0.18,
    0.58,
    0.17,
    top + 2,
    top + 6,
    "#f4f1ea",
    accent
  );
  // Coolers in a row along the side, and panels in the sun
  for (const y of [0.14, 0.26, 0.38]) {
    cooler(ctx, ox, oy, 0.7, y, top, 0.09);
  }
  solar(ctx, ox, oy, 0.66, 0.5, 0.88, 0.6, top);
  gableRoof(ctx, ox, oy, 0.2, 0.3, 0.6, 0.48, top, 4, "#9cc3d8", wall);
  plantRoom(ctx, ox, oy, 0.2, 0.62, 0.34, 0.76, top, top + 3, "#8f98a3");
  plantRoom(ctx, ox, oy, 0.42, 0.62, 0.54, 0.74, top, top + 2.5, "#9aa3ad");
  vent(ctx, ox, oy, 0.14, 0.84, top);
  vent(ctx, ox, oy, 0.2, 0.84, top);
  skylight(ctx, ox, oy, 0.3, 0.8, 0.56, 0.88, top);
  railing(ctx, ox, oy, [
    [near, far, top],
    [0.64, far, top],
  ]);
  railing(ctx, ox, oy, [
    [far, 0.64, top],
    [far, near, top],
  ]);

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
    // Thin bars between the thick ones, and the floors that show through
    seams(
      ctx,
      ox,
      oy,
      side,
      from,
      to,
      to,
      0,
      height,
      shade(frame, 1.25),
      0.035,
      0.2
    );
    courses(
      ctx,
      ox,
      oy,
      side,
      from,
      to,
      to,
      0,
      height,
      shade(frame, 1.25),
      floor / 2,
      0.2
    );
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
  doors(ctx, ox, oy, "right", from + 0.08, from + 0.24, to, 6);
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
  deck(
    ctx,
    ox,
    oy,
    from - 0.02,
    from - 0.02,
    to + 0.02,
    to + 0.02,
    height + 1.5,
    frame,
    0.02
  );
  aerial(ctx, ox, oy, from + 0.08, from + 0.08, height + 1.5, 6);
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
  ashlar(ctx, ox, oy, 0.12, 0.34, 0.4, 0.66, 0, 32, stone);
  band(ctx, ox, oy, 0.12, 0.34, 0.4, 0.66, 19.4, 20.2, shade(stone, 1.08));
  band(ctx, ox, oy, 0.12, 0.34, 0.4, 0.66, 30.8, 32, shade(stone, 1.08));
  windowBand(ctx, ox, oy, "left", 0.22, 0.3, 0.66, 22, 28, "#4a4f57");
  louvre(ctx, ox, oy, "left", 0.22, 0.3, 0.66, 22, 28, "#4a4f57");
  extra(() =>
    windowBand(ctx, ox, oy, "right", 0.46, 0.54, 0.4, 22, 28, "#4a4f57")
  );
  louvre(ctx, ox, oy, "right", 0.46, 0.54, 0.4, 22, 28, "#4a4f57");
  roundel(
    ctx,
    ox,
    oy,
    "left",
    0.26,
    0.66,
    15,
    2.8,
    "#3a3d42",
    "#f3f0e8",
    0,
    "#3a3d42"
  );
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
  tiles(
    ctx,
    ox,
    oy,
    [0.1, 0.68, 32],
    [0.42, 0.68, 32],
    [0.26, 0.5, 50],
    [0.26, 0.5, 50],
    shade(slate, 0.9)
  );
  tiles(
    ctx,
    ox,
    oy,
    [0.42, 0.68, 32],
    [0.42, 0.32, 32],
    [0.26, 0.5, 50],
    [0.26, 0.5, 50],
    shade(slate, 0.66)
  );
  cross(ctx, ox, oy, 0.26, 0.5, 50, 5);

  box(ctx, ox, oy, 0.38, 0.28, 0.9, 0.72, 0, 13, stone);
  ashlar(ctx, ox, oy, 0.38, 0.28, 0.9, 0.72, 0, 13, stone);
  extra(() => {
    // A buttress between every two windows
    for (const x of [0.41, 0.55, 0.69, 0.83]) {
      box(ctx, ox, oy, x, 0.72, x + 0.03, 0.75, 0, 10, stone);
    }
  });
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
    lancet(ctx, ox, oy, "left", from, from + 0.07, 0.72, 3.5, 10);
  }
  windowBand(ctx, ox, oy, "right", 0.43, 0.57, 0.9, 0, 8, "#6b4a2b");
  lamp(ctx, ox, oy, "right", 0.62, 0.9, 6.5);
  gableRoof(ctx, ox, oy, 0.36, 0.25, 0.92, 0.75, 13, 11, slate, stone);
  roundel(
    ctx,
    ox,
    oy,
    "right",
    0.5,
    0.9,
    14,
    3,
    shade(stone, 0.7),
    STAINED_GLASS,
    8,
    shade(stone, 0.8)
  );
  // The churchyard, and the path to the door
  lay(ctx, ox, oy, 0.9, 0.44, 0.99, 0.56, PAVING);
  graves(ctx, ox, oy, [
    [0.47, 0.84],
    [0.58, 0.9],
    [0.68, 0.83],
    [0.8, 0.88],
  ]);
  shrub(ctx, ox, oy, 0.93, 0.34, 0.8);
  shrub(ctx, ox, oy, 0.93, 0.66, 0.8);
}

// A lawn with paths to a fountain, and trees around it
function drawPark(ctx: Ctx, ox: number, oy: number, variant: number) {
  flat(ctx, ox, oy, 0.05, 0.05, 0.95, 0.95, look.lawn);
  flat(ctx, ox, oy, 0.45, 0.05, 0.55, 0.95, "#e3d6ad");
  flat(ctx, ox, oy, 0.05, 0.45, 0.95, 0.55, "#e3d6ad");
  // Beds of flowers where the paths cross, and a border along the paths
  for (const [x, y, flowers] of [
    [0.27, 0.27, "#d9534f"],
    [0.61, 0.27, "#e0a030"],
    [0.27, 0.61, "#c48ad6"],
    [0.61, 0.61, "#f7d9e3"],
  ] as const) {
    lay(ctx, ox, oy, x, y, x + 0.12, y + 0.12, "#5aa648");
    for (const [dx, dy] of [
      [0.015, 0.015],
      [0.065, 0.03],
      [0.03, 0.075],
      [0.08, 0.08],
    ]) {
      lay(ctx, ox, oy, x + dx, y + dy, x + dx + 0.025, y + dy + 0.025, flowers);
    }
  }
  for (const at of [0.44, 0.55]) {
    lay(ctx, ox, oy, at, 0.05, at + 0.01, 0.95, "#cdbf94");
    lay(ctx, ox, oy, 0.05, at, 0.95, at + 0.01, "#cdbf94");
  }
  lay(ctx, ox, oy, 0.45, 0.45, 0.55, 0.55, "#e3d6ad");
  cylinder(ctx, ox, oy, 0.5, 0.5, 0.15, 0, 2.5, "#cfc9bb", "#74b6e6");
  disc(ctx, ox, oy, 0.5, 0.5, 0.09, 2.5, "#a5d2f0");
  cylinder(ctx, ox, oy, 0.5, 0.5, 0.03, 2.5, 6, "#cfc9bb", "#e9f4fb");
  extra(() => {
    // The water that the fountain throws up, and where it comes down
    const { px, py } = spot(ox, oy, 0.5, 0.5);
    ctx.strokeStyle = ink("#e9f4fb");
    ctx.lineWidth = 0.4;
    ctx.beginPath();
    for (const reach of [-4.5, -2.4, 2.4, 4.5]) {
      ctx.moveTo(px, py - 6);
      ctx.quadraticCurveTo(px + reach * 0.6, py - 10, px + reach, py - 2.6);
    }
    ctx.moveTo(px, py - 6);
    ctx.lineTo(px, py - 9.5);
    ctx.stroke();
  });
  bench(ctx, ox, oy, 0.76, 0.41, true);
  bench(ctx, ox, oy, 0.14, 0.41, true);
  bench(ctx, ox, oy, 0.41, 0.76, false);
  lamppost(ctx, ox, oy, 0.42, 0.9, 8);
  lamppost(ctx, ox, oy, 0.9, 0.42, 8);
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
  ashlar(ctx, ox, oy, 0.3, 0.34, 0.78, 0.66, 0, 9, STONE);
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
    lancet(ctx, ox, oy, "left", from, from + 0.07, 0.66, 2.5, 7);
  }
  windowBand(ctx, ox, oy, "right", 0.45, 0.55, 0.78, 0, 6.5, CHURCH_DOOR);
  lamp(ctx, ox, oy, "right", 0.6, 0.78, 5.6);
  gableRoof(ctx, ox, oy, 0.28, 0.31, 0.8, 0.69, 9, 9, SLATE, STONE);
  roundel(
    ctx,
    ox,
    oy,
    "right",
    0.5,
    0.78,
    10.6,
    1.9,
    shade(STONE, 0.7),
    STAINED_GLASS,
    6,
    shade(STONE, 0.8)
  );
  box(ctx, ox, oy, 0.66, 0.45, 0.76, 0.55, 15, 22, STONE);
  windowBand(ctx, ox, oy, "left", 0.69, 0.73, 0.55, 17.5, 21, BELFRY);
  windowBand(ctx, ox, oy, "right", 0.48, 0.52, 0.76, 17.5, 21, BELFRY);
  // The bell shows in both of them
  panel(ctx, ox, oy, "left", 0.7, 0.72, 0.55, 18, 19.6, "#d9b44a");
  panel(ctx, ox, oy, "right", 0.49, 0.51, 0.76, 18, 19.6, "#b8963a");
  hipRoof(ctx, ox, oy, 0.64, 0.43, 0.78, 0.57, 22, 8, SLATE);
  cross(ctx, ox, oy, 0.71, 0.5, 30, 3.4);
  lay(ctx, ox, oy, 0.78, 0.45, 0.94, 0.55, PAVING);
  graves(ctx, ox, oy, [
    [0.36, 0.78],
    [0.48, 0.84],
    [0.6, 0.78],
  ]);
  shrub(ctx, ox, oy, 0.82, 0.68, 0.8);
}

// A church for a city: a long nave with a transept and a spire where they
// cross, and two towers on either side of its door
function drawCathedral(ctx: Ctx, ox: number, oy: number) {
  groundShadow(ctx, ox, oy + HALF_H + 3, 30);

  box(ctx, ox, oy, 0.06, 0.3, 0.76, 0.7, 0, 24, STONE);
  ashlar(ctx, ox, oy, 0.06, 0.3, 0.76, 0.7, 0, 24, STONE);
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
    lancet(ctx, ox, oy, "left", from, from + 0.06, 0.7, 6, 19);
  }
  extra(() => {
    // Buttresses along the nave, each with a pinnacle on top
    for (const x of [0.07, 0.18, 0.29, 0.5, 0.61, 0.72]) {
      box(ctx, ox, oy, x, 0.7, x + 0.025, 0.735, 0, 20, STONE);
      hipRoof(ctx, ox, oy, x, 0.7, x + 0.025, 0.735, 20, 4, SLATE);
    }
  });
  gableRoof(ctx, ox, oy, 0.04, 0.28, 0.76, 0.72, 24, 13, SLATE, STONE);

  box(ctx, ox, oy, 0.34, 0.7, 0.5, 0.84, 0, 24, STONE);
  ashlar(ctx, ox, oy, 0.34, 0.7, 0.5, 0.84, 0, 24, STONE);
  windowBand(ctx, ox, oy, "left", 0.39, 0.45, 0.84, 6, 20, STAINED_GLASS);
  lancet(ctx, ox, oy, "left", 0.39, 0.45, 0.84, 6, 20);
  gableRoof(ctx, ox, oy, 0.33, 0.5, 0.51, 0.86, 24, 9, SLATE, STONE, false);
  box(ctx, ox, oy, 0.39, 0.47, 0.45, 0.53, 33, 40, SLATE);
  louvre(ctx, ox, oy, "left", 0.4, 0.44, 0.53, 34.5, 39, BELFRY);
  hipRoof(ctx, ox, oy, 0.38, 0.46, 0.46, 0.54, 40, 15, SLATE);
  cross(ctx, ox, oy, 0.42, 0.5, 55, 4);

  // The front, from the far tower to the near one
  const tower = (y0: number) => {
    box(ctx, ox, oy, 0.74, y0, 0.94, y0 + 0.22, 0, 46, STONE);
    ashlar(ctx, ox, oy, 0.74, y0, 0.94, y0 + 0.22, 0, 46, STONE);
    for (const z of [11.4, 31.4, 44.8]) {
      band(
        ctx,
        ox,
        oy,
        0.74,
        y0,
        0.94,
        y0 + 0.22,
        z,
        z + 1.2,
        shade(STONE, 1.08)
      );
    }
    windowBand(ctx, ox, oy, "left", 0.8, 0.88, y0 + 0.22, 35, 43, BELFRY);
    louvre(ctx, ox, oy, "left", 0.8, 0.88, y0 + 0.22, 35, 43, BELFRY);
    lancet(ctx, ox, oy, "left", 0.81, 0.87, y0 + 0.22, 14, 24);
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
    louvre(ctx, ox, oy, "right", y0 + 0.07, y0 + 0.15, 0.94, 35, 43, BELFRY);
    lancet(ctx, ox, oy, "right", y0 + 0.08, y0 + 0.14, 0.94, 14, 24);
    hipRoof(ctx, ox, oy, 0.72, y0 - 0.02, 0.96, y0 + 0.24, 46, 20, SLATE);
    cross(ctx, ox, oy, 0.84, y0 + 0.11, 66, 4);
  };
  tower(0.2);
  box(ctx, ox, oy, 0.76, 0.42, 0.9, 0.58, 0, 34, STONE);
  ashlar(ctx, ox, oy, 0.76, 0.42, 0.9, 0.58, 0, 34, STONE);
  windowBand(ctx, ox, oy, "right", 0.45, 0.55, 0.9, 0, 11, CHURCH_DOOR);
  windowBand(ctx, ox, oy, "right", 0.46, 0.54, 0.9, 18, 27, STAINED_GLASS);
  // The door has a pointed arch over it, and a rose window over that
  patch(
    ctx,
    ox,
    oy,
    [
      [0.9, 0.45, 11],
      [0.9, 0.5, 14],
      [0.9, 0.55, 11],
    ],
    "#4a3320"
  );
  roundel(
    ctx,
    ox,
    oy,
    "right",
    0.5,
    0.9,
    23,
    4.4,
    shade(STONE, 0.7),
    STAINED_GLASS,
    10,
    shade(STONE, 0.8)
  );
  gableRoof(ctx, ox, oy, 0.76, 0.42, 0.9, 0.58, 34, 5, SLATE, STONE);
  tower(0.58);
  extra(() => {
    // Steps up to the doors
    box(ctx, ox, oy, 0.9, 0.43, 0.97, 0.57, 0, 1, shade(STONE, 0.92), STONE);
  });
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
  // Ripples on the water, stones on the shore, and more lilies
  for (const [x, y, long] of [
    [0.34, 0.4, 0.09],
    [0.52, 0.36, 0.07],
    [0.56, 0.72, 0.1],
    [0.3, 0.56, 0.06],
    [0.68, 0.42, 0.06],
  ]) {
    mark(
      ctx,
      ox,
      oy,
      [
        [x, y + long],
        [x + 0.008, y + long],
        [x + long + 0.008, y],
        [x + long, y],
      ],
      shade(water, 1.2)
    );
  }
  for (const [x, y] of [
    [0.5, 0.6],
    [0.33, 0.48],
    [0.56, 0.44],
  ]) {
    lay(ctx, ox, oy, x, y, x + 0.035, y + 0.035, "#5aa648");
    lay(ctx, ox, oy, x + 0.012, y + 0.012, x + 0.024, y + 0.024, "#f7d9e3");
  }
  extra(() => {
    for (const [x, y, size] of [
      [0.2, 0.62, 0.04],
      [0.25, 0.7, 0.03],
      [0.74, 0.3, 0.035],
      [0.62, 0.86, 0.04],
      [0.56, 0.9, 0.025],
    ]) {
      box(
        ctx,
        ox,
        oy,
        x,
        y,
        x + size,
        y + size,
        0,
        size * 30,
        "#a9a498",
        "#c2bdb1"
      );
    }
  });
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
  extra(() => {
    // The planks of the jetty, the posts it stands on, and a boat tied to it
    for (let x = 0.73; x < 0.94; x += 0.03) {
      line(
        ctx,
        ox,
        oy,
        [
          [x, 0.48, 1.2],
          [x, 0.55, 1.2],
        ],
        "#8a6642",
        0.25
      );
    }
    for (const x of [0.71, 0.82]) {
      box(ctx, ox, oy, x, 0.55, x + 0.012, 0.562, 0, 2.6, "#6b4a2b");
    }
    quad(
      ctx,
      ox,
      oy,
      [
        [0.6, 0.6, 0.3],
        [0.63, 0.57, 0.3],
        [0.76, 0.57, 0.3],
        [0.79, 0.6, 0.3],
        [0.76, 0.63, 0.3],
        [0.63, 0.63, 0.3],
      ],
      "#b5533c"
    );
    quad(
      ctx,
      ox,
      oy,
      [
        [0.63, 0.585, 0.3],
        [0.755, 0.585, 0.3],
        [0.755, 0.615, 0.3],
        [0.63, 0.615, 0.3],
      ],
      "#e9dcc0"
    );
    for (const x of [0.67, 0.72]) {
      line(
        ctx,
        ox,
        oy,
        [
          [x, 0.585, 0.3],
          [x, 0.615, 0.3],
        ],
        "#8a6642",
        0.4
      );
    }
    // Ducks
    for (const [x, y] of [
      [0.4, 0.56],
      [0.45, 0.6],
      [0.47, 0.4],
    ]) {
      const { px, py } = spot(ox, oy, x, y);
      oval(ctx, px, py - 0.4, 1.3, 0.8, "#f4f1ea");
      oval(ctx, px + 1.1, py - 1, 0.55, 0.5, "#f4f1ea");
      oval(ctx, px + 1.8, py - 0.9, 0.35, 0.2, "#e0a030");
    }
  });
  bench(ctx, ox, oy, 0.87, 0.7, false);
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
  joints(ctx, ox, oy, 0.09, 0.09, 0.91, 0.91, shade(PAVING, 0.9), 0.082);
  const bed = (x: number, y: number, flowers: string) => {
    box(ctx, ox, oy, x, y, x + 0.2, y + 0.2, 0, 1.5, "#8a8478", "#4f9a3f");
    flat(ctx, ox, oy, x + 0.04, y + 0.04, x + 0.16, y + 0.16, flowers);
    extra(() => {
      // Rows of flowers, and a small tree clipped round in the middle
      for (const at of [0.075, 0.115]) {
        quad(
          ctx,
          ox,
          oy,
          [
            [x + 0.04, y + at, 1.5],
            [x + 0.16, y + at, 1.5],
            [x + 0.16, y + at + 0.012, 1.5],
            [x + 0.04, y + at + 0.012, 1.5],
          ],
          shade(flowers, 0.8)
        );
      }
      const { px, py } = spot(ox, oy, x + 0.1, y + 0.1);
      upright(ctx, px, py, (ctx) => {
        oval(ctx, px, py - 4.2, 2.2, 2.4, "#3f8a3a");
        oval(ctx, px - 0.6, py - 4.9, 1.2, 1.2, "#4f9a3f");
      });
    });
  };
  bed(0.14, 0.14, "#d9534f");
  bed(0.66, 0.14, "#e0a030");
  bed(0.14, 0.66, "#e0a030");
  groundShadow(ctx, ox, oy + HALF_H + 1, 9);
  box(ctx, ox, oy, 0.36, 0.36, 0.64, 0.64, 0, 2.5, shade(STONE, 0.92), STONE);
  box(ctx, ox, oy, 0.42, 0.42, 0.58, 0.58, 2.5, 12, shade(STONE, 0.96), STONE);
  windowBand(ctx, ox, oy, "right", 0.46, 0.54, 0.58, 5, 9.5, "#8a6f3a");
  windowBand(ctx, ox, oy, "left", 0.46, 0.54, 0.58, 5, 9.5, "#8a6f3a");
  // What the plaques say, and a ledge around the top and the foot of it
  for (const side of ["left", "right"] as const) {
    for (const z of [6, 7.2, 8.4]) {
      panel(
        ctx,
        ox,
        oy,
        side,
        0.47,
        z === 6 ? 0.51 : 0.53,
        0.58,
        z,
        z + 0.4,
        "#d9c48a"
      );
    }
  }
  band(ctx, ox, oy, 0.42, 0.42, 0.58, 0.58, 11, 12, shade(STONE, 1.1));
  band(ctx, ox, oy, 0.42, 0.42, 0.58, 0.58, 2.5, 3.5, shade(STONE, 1.1));
  // Standing, with one arm held up
  box(ctx, ox, oy, 0.465, 0.465, 0.535, 0.535, 12, 20, bronze);
  box(ctx, ox, oy, 0.455, 0.455, 0.545, 0.545, 20, 24, bronze);
  // The folds of a coat, a belt, and the light on a shoulder
  seams(
    ctx,
    ox,
    oy,
    "left",
    0.465,
    0.535,
    0.535,
    12,
    19.4,
    shade(bronze, 0.66),
    0.018,
    0.25
  );
  seams(
    ctx,
    ox,
    oy,
    "right",
    0.465,
    0.535,
    0.535,
    12,
    19.4,
    shade(bronze, 0.5),
    0.018,
    0.25
  );
  band(ctx, ox, oy, 0.455, 0.455, 0.545, 0.545, 20, 20.7, shade(bronze, 0.7));
  panel(ctx, ox, oy, "left", 0.46, 0.5, 0.545, 22.6, 23.8, shade(bronze, 1.15));
  cylinder(ctx, ox, oy, 0.5, 0.5, 0.028, 24, 28.5, bronze);
  box(ctx, ox, oy, 0.545, 0.49, 0.565, 0.51, 22, 32, bronze);
  box(ctx, ox, oy, 0.54, 0.485, 0.57, 0.515, 32, 34, "#d9b44a");
  extra(() => {
    // The flame of the torch, and a wreath at the foot of the plinth
    const { px, py } = spot(ox, oy, 0.555, 0.5);
    oval(ctx, px, py - 35, 0.9, 1.5, "#f2c14e");
    oval(ctx, px, py - 34.6, 0.45, 0.8, "#fbe9a8");
    const foot = spot(ox, oy, 0.6, 0.66);
    oval(ctx, foot.px, foot.py - 3.4, 1.5, 1.5, "#3f8a3a");
    oval(ctx, foot.px, foot.py - 3.4, 0.7, 0.7, "#d9534f");
    // Posts around it, with a chain from one to the next
    const posts = [
      [0.32, 0.68],
      [0.5, 0.68],
      [0.68, 0.68],
      [0.68, 0.5],
      [0.68, 0.32],
    ];
    for (const [x, y] of posts) {
      box(
        ctx,
        ox,
        oy,
        x - 0.008,
        y - 0.008,
        x + 0.008,
        y + 0.008,
        0,
        2.4,
        "#3a3d42"
      );
    }
    line(
      ctx,
      ox,
      oy,
      posts.map(([x, y]) => [x, y, 1.9]),
      "#3a3d42",
      0.3
    );
  });
  box(ctx, ox, oy, 0.42, 0.8, 0.58, 0.85, 0, 2.2, "#8a6642", "#a67c52");
  extra(() => {
    // The bench has a back, and slats to sit on
    box(ctx, ox, oy, 0.42, 0.8, 0.58, 0.808, 2.2, 3.6, "#8a6642");
    line(
      ctx,
      ox,
      oy,
      [
        [0.42, 0.83, 2.2],
        [0.58, 0.83, 2.2],
      ],
      "#8a6642",
      0.25
    );
  });
  bed(0.66, 0.66, "#d9534f");
  lamppost(ctx, ox, oy, 0.12, 0.88, 9);
  lamppost(ctx, ox, oy, 0.88, 0.12, 9);
}

// A hall of pale stone behind a row of columns, up a few steps
function drawMuseum(ctx: Ctx, ox: number, oy: number) {
  const stone = "#e6dcc6";
  const copper = "#6f9a8d";
  groundShadow(ctx, ox, oy + HALF_H + 3, 28);
  box(ctx, ox, oy, 0.05, 0.12, 0.97, 0.88, 0, 1.5, shade(stone, 0.86), stone);
  box(ctx, ox, oy, 0.07, 0.14, 0.94, 0.86, 1.5, 3, shade(stone, 0.9), stone);
  // The edges of the steps
  for (const [x, y, z] of [
    [0.97, 0.88, 0.75],
    [0.94, 0.86, 2.25],
  ]) {
    line(
      ctx,
      ox,
      oy,
      [
        [1.02 - x, y, z],
        [x, y, z],
        [x, 1 - y, z],
      ],
      shade(stone, 0.7),
      0.25
    );
  }
  box(ctx, ox, oy, 0.1, 0.18, 0.78, 0.82, 3, 19, stone);
  ashlar(ctx, ox, oy, 0.1, 0.18, 0.78, 0.82, 3, 19, stone, 3.2);
  for (const from of [0.15, 0.29, 0.43, 0.57]) {
    windowBand(ctx, ox, oy, "left", from, from + 0.07, 0.82, 7, 16, "#4a5a6b");
    // A frame of stone around every window, with a ledge over it
    panel(
      ctx,
      ox,
      oy,
      "left",
      from - 0.012,
      from + 0.082,
      0.82,
      16,
      17,
      shade(stone, 1.05)
    );
    panel(
      ctx,
      ox,
      oy,
      "left",
      from - 0.008,
      from + 0.078,
      0.82,
      6.3,
      7,
      shade(stone, 1.05)
    );
    seams(
      ctx,
      ox,
      oy,
      "left",
      from,
      from + 0.07,
      0.82,
      7,
      16,
      "#dfe3e6",
      0.035,
      0.3
    );
    courses(
      ctx,
      ox,
      oy,
      "left",
      from,
      from + 0.07,
      0.82,
      7,
      16,
      "#dfe3e6",
      3,
      0.25
    );
  }
  windowBand(ctx, ox, oy, "right", 0.43, 0.57, 0.78, 3, 14, "#5a4630");
  // The door is two leaves of bronze, with panels in them
  line(
    ctx,
    ox,
    oy,
    [
      [0.78, 0.5, 3],
      [0.78, 0.5, 14],
    ],
    "#2f2418",
    0.4
  );
  for (const from of [0.445, 0.515]) {
    for (const z of [4, 7.5, 11]) {
      panel(
        ctx,
        ox,
        oy,
        "right",
        from,
        from + 0.04,
        0.78,
        z,
        z + 2.4,
        "#6f5a3e"
      );
    }
  }
  // Banners for what is on show, on either side of the door
  windowBand(ctx, ox, oy, "right", 0.27, 0.32, 0.78, 8, 17, "#b23a2e");
  windowBand(ctx, ox, oy, "right", 0.68, 0.73, 0.78, 8, 17, "#2f6fa8");
  for (const from of [0.27, 0.68]) {
    panel(
      ctx,
      ox,
      oy,
      "right",
      from + 0.012,
      from + 0.038,
      0.78,
      13.4,
      15.6,
      "#f1e3b5"
    );
    for (const z of [9.4, 10.6, 11.8]) {
      panel(
        ctx,
        ox,
        oy,
        "right",
        from + 0.01,
        from + 0.04,
        0.78,
        z,
        z + 0.4,
        "#f1e3b5"
      );
    }
  }
  for (const y of [0.22, 0.36, 0.5, 0.64, 0.78]) {
    cylinder(ctx, ox, oy, 0.87, y, 0.024, 3, 19, shade(stone, 1.05));
    extra(() => {
      // Every column stands on a block, is grooved, and carries another
      staves(ctx, ox, oy, 0.87, y, 0.024, 4, 18, shade(stone, 0.8), 4, 0.2);
      box(ctx, ox, oy, 0.84, y - 0.03, 0.9, y + 0.03, 3, 4, shade(stone, 1.02));
      box(
        ctx,
        ox,
        oy,
        0.84,
        y - 0.03,
        0.9,
        y + 0.03,
        18,
        19,
        shade(stone, 1.02)
      );
    });
  }
  box(ctx, ox, oy, 0.1, 0.16, 0.92, 0.84, 19, 22, stone, shade(stone, 1.04));
  // Blocks all along the band under the roof
  seams(
    ctx,
    ox,
    oy,
    "left",
    0.1,
    0.92,
    0.84,
    19.6,
    21.4,
    shade(stone, 0.7),
    0.045,
    0.5
  );
  seams(
    ctx,
    ox,
    oy,
    "right",
    0.16,
    0.84,
    0.92,
    19.6,
    21.4,
    shade(stone, 0.55),
    0.045,
    0.5
  );
  gableRoof(ctx, ox, oy, 0.08, 0.14, 0.94, 0.86, 22, 10, copper, stone);
  // Figures carved in the stone under the point of the roof
  patch(
    ctx,
    ox,
    oy,
    [
      [0.94, 0.26, 23],
      [0.94, 0.5, 29.6],
      [0.94, 0.74, 23],
    ],
    shade(stone, 0.56)
  );
  for (const [y, tall] of [
    [0.36, 2],
    [0.43, 3.4],
    [0.5, 4.6],
    [0.57, 3.4],
    [0.64, 2],
  ]) {
    panel(
      ctx,
      ox,
      oy,
      "right",
      y - 0.012,
      y + 0.012,
      0.94,
      23.2,
      23.2 + tall,
      shade(stone, 0.8)
    );
  }
  extra(() => {
    // A lion of stone on either side of the steps
    for (const y of [0.2, 0.74]) {
      box(
        ctx,
        ox,
        oy,
        0.95,
        y,
        1.0,
        y + 0.06,
        0,
        2.4,
        shade(stone, 0.9),
        stone
      );
      box(ctx, ox, oy, 0.955, y + 0.012, 0.995, y + 0.048, 2.4, 4.2, "#b9ae96");
      box(ctx, ox, oy, 0.975, y + 0.016, 0.995, y + 0.044, 4.2, 5.6, "#b9ae96");
    }
  });
  flag(ctx, ox, oy, 0.92, 0.84, 22, 9, "#b23a2e");
}

// An obelisk with a golden tip, in the middle of a round square
function drawMonument(ctx: Ctx, ox: number, oy: number) {
  const stone = "#e4dfd2";
  flat(ctx, ox, oy, 0.05, 0.05, 0.95, 0.95, look.lawn);
  flat(ctx, ox, oy, 0.45, 0.05, 0.55, 0.95, PAVING);
  flat(ctx, ox, oy, 0.05, 0.45, 0.95, 0.55, PAVING);
  pool(ctx, ox, oy, 0.5, 0.5, 0.38, shade(PAVING, 0.9), ROUND);
  pool(ctx, ox, oy, 0.5, 0.5, 0.34, PAVING, ROUND);
  extra(() => {
    // Rings of darker stone in the paving, and lines out from the middle
    pool(ctx, ox, oy, 0.5, 0.5, 0.275, shade(PAVING, 0.9), ROUND);
    pool(ctx, ox, oy, 0.5, 0.5, 0.26, PAVING, ROUND);
    for (let index = 0; index < 12; index++) {
      const angle = ((index + 0.5) / 12) * Math.PI * 2;
      const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
      quad(
        ctx,
        ox,
        oy,
        [
          [0.5 + dx * 0.2 - dy * 0.004, 0.5 + dy * 0.2 + dx * 0.004, 0],
          [0.5 + dx * 0.34 - dy * 0.004, 0.5 + dy * 0.34 + dx * 0.004, 0],
          [0.5 + dx * 0.34 + dy * 0.004, 0.5 + dy * 0.34 - dx * 0.004, 0],
          [0.5 + dx * 0.2 + dy * 0.004, 0.5 + dy * 0.2 - dx * 0.004, 0],
        ],
        shade(PAVING, 0.9)
      );
    }
    // Flowers in a ring around it
    for (let index = 0; index < 16; index++) {
      const angle = (index / 16) * Math.PI * 2;
      const [x, y] = [
        0.5 + Math.cos(angle) * 0.305,
        0.5 + Math.sin(angle) * 0.305,
      ];
      quad(
        ctx,
        ox,
        oy,
        [
          [x - 0.014, y - 0.014, 0],
          [x + 0.014, y - 0.014, 0],
          [x + 0.014, y + 0.014, 0],
          [x - 0.014, y + 0.014, 0],
        ],
        index % 2 ? "#d9534f" : "#e0a030"
      );
    }
  });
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
  // What the plaques say, a ledge around the block, and the edges of the
  // steps
  for (const side of ["left", "right"] as const) {
    for (const z of [7.8, 8.9, 10]) {
      panel(
        ctx,
        ox,
        oy,
        side,
        0.48,
        z === 7.8 ? 0.505 : 0.52,
        0.56,
        z,
        z + 0.35,
        "#d9c48a"
      );
    }
  }
  band(ctx, ox, oy, 0.44, 0.44, 0.56, 0.56, 12, 13, shade(stone, 1.1));
  for (const [inset, z] of [
    [0.34, 1.25],
    [0.4, 3.75],
  ]) {
    line(
      ctx,
      ox,
      oy,
      [
        [inset, 1 - inset, z],
        [1 - inset, 1 - inset, z],
        [1 - inset, inset, z],
      ],
      shade(stone, 0.72),
      0.25
    );
  }
  extra(() => {
    // A wreath on each side of it
    for (const [x, y] of [
      [0.5, 0.61],
      [0.61, 0.5],
    ]) {
      const { px, py } = spot(ox, oy, x, y);
      oval(ctx, px, py - 6.2, 1.5, 1.5, "#3f8a3a");
      oval(ctx, px, py - 6.2, 0.7, 0.7, "#d9534f");
    }
  });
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
  extra(() => {
    // Lines of writing cut into the shaft, and the blocks it is built of
    const at = (z: number) => wide + ((narrow - wide) * (z - 13)) / 33;
    for (let z = 16; z < 46; z += 3) {
      const half = at(z);
      line(
        ctx,
        ox,
        oy,
        [
          [0.5 - half, 0.5 + half, z],
          [0.5 + half, 0.5 + half, z],
          [0.5 + half, 0.5 - half, z],
        ],
        shade(stone, 0.72),
        0.2
      );
    }
    for (let z = 17; z < 30; z += 3) {
      const half = at(z) * 0.55;
      line(
        ctx,
        ox,
        oy,
        [
          [0.5 - half, 0.5 + at(z), z],
          [0.5 + half, 0.5 + at(z), z],
        ],
        "#b9a36a",
        0.5
      );
    }
    // Posts around it, with a chain from one to the next
    const posts = [
      [0.28, 0.72],
      [0.5, 0.72],
      [0.72, 0.72],
      [0.72, 0.5],
      [0.72, 0.28],
    ];
    for (const [x, y] of posts) {
      box(
        ctx,
        ox,
        oy,
        x - 0.008,
        y - 0.008,
        x + 0.008,
        y + 0.008,
        0,
        2.4,
        "#3a3d42"
      );
    }
    line(
      ctx,
      ox,
      oy,
      posts.map(([x, y]) => [x, y, 1.9]),
      "#3a3d42",
      0.3
    );
  });
  bench(ctx, ox, oy, 0.45, 0.86, true);
  bench(ctx, ox, oy, 0.86, 0.45, false);
  cypress(0.83, 0.83);
  lamppost(ctx, ox, oy, 0.4, 0.94, 8);
  lamppost(ctx, ox, oy, 0.94, 0.4, 8);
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
  ashlar(ctx, ox, oy, 0.12, 0.12, 0.88, 0.88, 0, 3, shade(STONE, 0.88), 1.5);
  box(ctx, ox, oy, 0.88, 0.42, 0.95, 0.58, 0, 1.5, shade(STONE, 0.88), STONE);
  extra(() => {
    // The slabs that the platform is paved with
    for (let at = 0.2; at < 0.88; at += 0.095) {
      line(
        ctx,
        ox,
        oy,
        [
          [at, 0.76, 3],
          [at, 0.88, 3],
        ],
        shade(STONE, 0.86),
        0.25
      );
      line(
        ctx,
        ox,
        oy,
        [
          [0.76, at, 3],
          [0.88, at, 3],
        ],
        shade(STONE, 0.86),
        0.25
      );
    }
  });

  // A floor of the temple: posts of dark wood at its corners and between
  // its windows, a beam on top of them, and paper windows with a lattice
  const dress = (from: number, to: number, z0: number, z1: number) => {
    const span = to - from;
    for (const side of ["left", "right"] as const) {
      const dark = side === "left" ? "#7a2a1f" : "#5f2018";
      for (const part of [0, 0.34, 0.66, 1]) {
        const a = from + (span - 0.02) * part;
        panel(ctx, ox, oy, side, a, a + 0.02, to, z0, z1, dark);
      }
      panel(ctx, ox, oy, side, from, to, to, z1 - 1.2, z1, dark);
      panel(ctx, ox, oy, side, from, to, to, z1 - 0.5, z1 - 0.2, gold);
    }
  };
  const lattice = (
    side: "left" | "right",
    from: number,
    to: number,
    at: number,
    z0: number,
    z1: number
  ) => {
    seams(
      ctx,
      ox,
      oy,
      side,
      from,
      to,
      at,
      z0,
      z1,
      "#8a5a3a",
      (to - from) / 4,
      0.25
    );
    courses(
      ctx,
      ox,
      oy,
      side,
      from,
      to,
      at,
      z0,
      z1,
      "#8a5a3a",
      (z1 - z0) / 3,
      0.25
    );
  };
  // A lantern of red paper, hanging from the corner of a roof
  const lantern = (x: number, y: number, z: number) =>
    extra(() => {
      const { px, py } = spot(ox, oy, x, y);
      ctx.strokeStyle = ink("#3a3d42");
      ctx.lineWidth = 0.25;
      ctx.beginPath();
      ctx.moveTo(px, py - z);
      ctx.lineTo(px, py - z + 1.2);
      ctx.stroke();
      oval(ctx, px, py - z + 2.2, 0.9, 1.1, "#d9423a");
      oval(ctx, px, py - z + 2.2, 0.35, 0.9, "#f2c14e");
    });

  box(ctx, ox, oy, 0.24, 0.24, 0.76, 0.76, 3, 12, walls);
  dress(0.24, 0.76, 3, 12);
  for (const from of [0.31, 0.6]) {
    windowBand(ctx, ox, oy, "left", from, from + 0.09, 0.76, 6, 10, paper);
    lattice("left", from, from + 0.09, 0.76, 6, 10);
  }
  windowBand(ctx, ox, oy, "right", 0.43, 0.57, 0.76, 3, 10.5, "#4a2219");
  // The doors, with a ring of brass in each leaf
  line(
    ctx,
    ox,
    oy,
    [
      [0.76, 0.5, 3],
      [0.76, 0.5, 10.5],
    ],
    "#2a120d",
    0.4
  );
  for (const from of [0.475, 0.51]) {
    panel(ctx, ox, oy, "right", from, from + 0.015, 0.76, 6.2, 7, gold);
  }
  for (const from of [0.3, 0.62]) {
    extra(() =>
      windowBand(ctx, ox, oy, "right", from, from + 0.08, 0.76, 6, 10, paper)
    );
    lattice("right", from, from + 0.08, 0.76, 6, 10);
  }
  box(ctx, ox, oy, 0.14, 0.14, 0.86, 0.86, 12, 13, gold);
  hipRoof(ctx, ox, oy, 0.13, 0.13, 0.87, 0.87, 13, 7, tiles);
  lantern(0.14, 0.86, 12);
  lantern(0.86, 0.86, 12);
  lantern(0.86, 0.14, 12);

  box(ctx, ox, oy, 0.33, 0.33, 0.67, 0.67, 15, 23, walls);
  dress(0.33, 0.67, 15, 23);
  windowBand(ctx, ox, oy, "left", 0.45, 0.55, 0.67, 17.5, 21, paper);
  windowBand(ctx, ox, oy, "right", 0.45, 0.55, 0.67, 17.5, 21, paper);
  lattice("left", 0.45, 0.55, 0.67, 17.5, 21);
  lattice("right", 0.45, 0.55, 0.67, 17.5, 21);
  box(ctx, ox, oy, 0.24, 0.24, 0.76, 0.76, 23, 24, gold);
  hipRoof(ctx, ox, oy, 0.23, 0.23, 0.77, 0.77, 24, 6, tiles);
  lantern(0.24, 0.76, 23);
  lantern(0.76, 0.76, 23);
  lantern(0.76, 0.24, 23);

  box(ctx, ox, oy, 0.4, 0.4, 0.6, 0.6, 26, 33, walls);
  dress(0.4, 0.6, 26, 33);
  windowBand(ctx, ox, oy, "left", 0.46, 0.54, 0.6, 28, 31, paper);
  windowBand(ctx, ox, oy, "right", 0.46, 0.54, 0.6, 28, 31, paper);
  lattice("left", 0.46, 0.54, 0.6, 28, 31);
  lattice("right", 0.46, 0.54, 0.6, 28, 31);
  box(ctx, ox, oy, 0.31, 0.31, 0.69, 0.69, 33, 34, gold);
  hipRoof(ctx, ox, oy, 0.3, 0.3, 0.7, 0.7, 34, 9, tiles);
  box(ctx, ox, oy, 0.49, 0.49, 0.51, 0.51, 41, 49, gold);
  extra(() => {
    // Rings around the spire, and a ball on top of it
    for (const z of [43, 45, 47]) {
      box(ctx, ox, oy, 0.48, 0.48, 0.52, 0.52, z, z + 0.6, gold);
    }
    const { px, py } = spot(ox, oy, 0.5, 0.5);
    oval(ctx, px, py - 50, 1, 1, gold);
    // A lantern of stone on either side of the steps, and a rail of red
    // wood around the platform
    for (const y of [0.34, 0.62]) {
      box(ctx, ox, oy, 0.8, y, 0.84, y + 0.04, 3, 5.2, shade(STONE, 0.9));
      box(
        ctx,
        ox,
        oy,
        0.79,
        y - 0.01,
        0.85,
        y + 0.05,
        5.2,
        7,
        "#f2d98a",
        STONE
      );
      hipRoof(
        ctx,
        ox,
        oy,
        0.78,
        y - 0.02,
        0.86,
        y + 0.06,
        7,
        1.6,
        shade(STONE, 0.8)
      );
    }
  });
  railing(
    ctx,
    ox,
    oy,
    [
      [0.12, 0.88, 3],
      [0.88, 0.88, 3],
      [0.88, 0.58, 3],
    ],
    "#9a2f22",
    2,
    0.05
  );
  railing(
    ctx,
    ox,
    oy,
    [
      [0.88, 0.42, 3],
      [0.88, 0.12, 3],
    ],
    "#9a2f22",
    2,
    0.05
  );
}

// A mast with a bank of lamps on top, which stands along x or along y. The
// lamps are in the side of it that faces the pitch, which is the side that
// shows, or the one that doesn't.
function floodlight(
  ctx: Ctx,
  ox: number,
  oy: number,
  x: number,
  y: number,
  alongX: boolean,
  lit: boolean
) {
  const housing = "#565c64";
  const [wide, thin] = [0.1, 0.022];
  const [z0, z1] = [35, 43];
  const [dx, dy] = alongX ? [wide, thin] : [thin, wide];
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
  box(ctx, ox, oy, x - dx, y - dy, x + dx, y + dy, z0, z1, housing);
  const side = alongX ? "left" : "right";
  const [middle, at] = alongX ? [x, y + thin] : [y, x + thin];
  if (!lit) {
    // From behind, the frame that holds the lamps
    for (const z of [z0 + 2.5, z1 - 3.5]) {
      windowBand(
        ctx,
        ox,
        oy,
        side,
        middle - wide,
        middle + wide,
        at,
        z,
        z + 1,
        "#444a52"
      );
    }
    return;
  }
  const lamp = (wide * 2 - 0.02) / 4;
  for (let column = 0; column < 4; column++) {
    const from = middle - wide + 0.016 + column * lamp;
    for (const z of [z0 + 1, z0 + 4.5]) {
      windowBand(
        ctx,
        ox,
        oy,
        side,
        from,
        from + lamp - 0.012,
        at,
        z,
        z + 2.5,
        "#fbf6d8"
      );
    }
  }
}

// Stands on all four sides of a pitch. The two at the back are tall, with
// rows of seats that come down to the pitch, and the two at the front are
// low, so the pitch shows from where the map is looked at.
function drawStadium(ctx: Ctx, ox: number, oy: number) {
  const concrete = "#d5d1c7";
  const chalk = "#eef5ea";
  const red = "#c8504b";
  const white = "#e9e5db";
  // Where the stands start and end, and where the seats do: there is a
  // walk along the top of them. Then how high the back row and the front
  // row are, and how many rows there are.
  const [edge, end] = [0.14, 1.86];
  const [top, foot] = [0.19, 0.47];
  const [high, low] = [21, 3];
  const rows = 9;

  ground(ctx, ox, oy, "#b9b5aa");
  floodlight(ctx, ox, oy, 0.07, 0.07, true, true);

  // The two stands at the back meet in the far corner. First what they
  // stand on, then the seats, row by row, of which the middle ones are
  // white.
  box(ctx, ox, oy, edge, edge, end, top, 0, high + 2, concrete);
  box(ctx, ox, oy, edge, top, top, end, 0, high + 2, concrete);
  box(ctx, ox, oy, top, top, end, foot, 0, low, concrete);
  box(ctx, ox, oy, top, foot, foot, end, 0, low, concrete);
  for (let row = 0; row < rows; row++) {
    const [d0, d1] = [row, row + 1].map(
      (at) => top + ((foot - top) * at) / rows
    );
    const [z0, z1] = [row, row + 1].map(
      (at) => high - ((high - low) * at) / rows
    );
    const color = shade(row >= 3 && row < 6 ? white : red, row % 2 ? 0.94 : 1);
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
  }
  // Stairs between the seats
  for (const at of [0.74, 1.0, 1.26, 1.52]) {
    const stairs = 0.022;
    quad(
      ctx,
      ox,
      oy,
      [
        [at, top, high],
        [at + stairs, top, high],
        [at + stairs, foot, low],
        [at, foot, low],
      ],
      concrete
    );
    quad(
      ctx,
      ox,
      oy,
      [
        [top, at, high],
        [top, at + stairs, high],
        [foot, at + stairs, low],
        [foot, at, low],
      ],
      shade(concrete, 0.86)
    );
  }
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
  for (const digits of [0.84, 1.04]) {
    windowBand(
      ctx,
      ox,
      oy,
      "left",
      digits,
      digits + 0.12,
      top,
      high + 4,
      high + 8,
      "#f1c84b"
    );
  }
  floodlight(ctx, ox, oy, 1.93, 0.07, true, true);
  floodlight(ctx, ox, oy, 0.07, 1.93, false, true);

  // A running track around the pitch
  flat(ctx, ox, oy, foot, foot, 2 - foot, 2 - foot, "#c98a6b");
  const [near, far] = [0.56, 1.44];
  const stripe = (far - near) / 5;
  flat(ctx, ox, oy, near, near, far, far, "#58a84a");
  for (const index of [0, 2, 4]) {
    const from = near + index * stripe;
    flat(ctx, ox, oy, from, near, from + stripe, far, "#62b453");
  }
  const line = 0.018;
  pool(ctx, ox, oy, 1, 1, 0.13, chalk, ROUND);
  pool(ctx, ox, oy, 1, 1, 0.13 - line, "#62b453", ROUND);
  flat(ctx, ox, oy, 1 - line / 2, near, 1 + line / 2, far, chalk);
  flat(ctx, ox, oy, near, near, far, near + line, chalk);
  flat(ctx, ox, oy, near, far - line, far, far, chalk);
  flat(ctx, ox, oy, near, near, near + line, far, chalk);
  flat(ctx, ox, oy, far - line, near, far, far, chalk);
  // The penalty area and the goal at each end
  for (const [goal, area] of [
    [near, near + 0.14],
    [far, far - 0.14],
  ]) {
    const [x0, x1] = [Math.min(goal, area), Math.max(goal, area)];
    flat(ctx, ox, oy, x0, 0.82, x1, 0.82 + line, chalk);
    flat(ctx, ox, oy, x0, 1.18 - line, x1, 1.18, chalk);
    flat(ctx, ox, oy, area - line / 2, 0.82, area + line / 2, 1.18, chalk);
    box(ctx, ox, oy, goal - 0.012, 0.94, goal + 0.012, 1.06, 0, 2.5, "#f7f7f2");
  }

  // The two stands at the front: two low steps of seats, seen from behind
  const steps = [
    { from: 2 - foot, to: 1.7, height: 3, color: white },
    { from: 1.7, to: end, height: 7, color: red },
  ];
  for (const { from, to, height, color } of steps) {
    box(ctx, ox, oy, from, foot, to, to, 0, height, concrete, color);
    box(ctx, ox, oy, foot, from, from, to, 0, height, concrete, color);
  }
  // The way in, on both sides of the front corner
  windowBand(ctx, ox, oy, "left", 0.93, 1.07, end, 0, 5.5, "#4a4f57");
  windowBand(ctx, ox, oy, "right", 0.93, 1.07, end, 0, 5.5, "#3f444b");
  floodlight(ctx, ox, oy, 1.93, 1.93, true, false);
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

function mound(
  ctx: Ctx,
  ox: number,
  oy: number,
  cx: number,
  cy: number,
  radius: number,
  height: number,
  color: string
) {
  const px = ox + (cx - cy) * HALF_W;
  const py = oy + (cx + cy) * HALF_H;
  const rx = radius * Math.SQRT2 * HALF_W;
  const ry = radius * Math.SQRT2 * HALF_H;
  upright(ctx, px, py, (ctx) => {
    ctx.beginPath();
    ctx.moveTo(px - rx, py);
    ctx.quadraticCurveTo(
      px - rx * 0.3,
      py - height * 1.6,
      px + rx * 0.1,
      py - height
    );
    ctx.quadraticCurveTo(px + rx * 0.6, py - height * 0.7, px + rx, py);
    ctx.ellipse(px, py, rx, ry, 0, 0, Math.PI);
    ctx.closePath();
    ctx.fillStyle = ink(color);
    ctx.fill();
  });
}

function derrick(ctx: Ctx, x: number, y: number, height: number) {
  groundShadow(ctx, x, y, 9);
  upright(ctx, x, y, (ctx) => {
    ctx.strokeStyle = ink("#3a3d42");
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(x - 7, y);
    ctx.lineTo(x, y - height);
    ctx.lineTo(x + 7, y);
    for (const t of [0.3, 0.55, 0.78]) {
      const half = 7 * (1 - t);
      ctx.moveTo(x - half, y - height * t);
      ctx.lineTo(x + half, y - height * t);
    }
    ctx.stroke();
    ctx.fillStyle = ink("#3a3d42");
    ctx.fillRect(x - 2, y - height - 2, 4, 3);
  });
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

/* ------------------------------------------------------------------------
 * What industries are dressed with
 * --------------------------------------------------------------------- */

// The joints between the slabs of a yard that is paved all over
function paved(ctx: Ctx, ox: number, oy: number, color: string) {
  joints(ctx, ox, oy, 0.04, 0.04, 1.96, 1.96, shade(color, 0.94), 0.24);
}

// A fence of wire along the two edges of a yard that face the map, with a
// gap in it for the gate
function fenced(
  ctx: Ctx,
  ox: number,
  oy: number,
  color = "#7f858c",
  gate: readonly [number, number] = [0.86, 1.14]
) {
  fence(ctx, ox, oy, 1.95, 0.06, 1.95, gate[0], color, 2.4);
  fence(ctx, ox, oy, 1.95, gate[1], 1.95, 1.95, color, 2.4);
  fence(ctx, ox, oy, 0.06, 1.95, 1.95, 1.95, color, 2.4);
}

// The walls of a shed, in the two sides of it that face the map: sheets
// of metal with a seam where one meets the next, or boards
function cladding(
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
  kind: "sheets" | "boards" | "bricks" | "blocks" = "sheets"
) {
  const sides = [
    ["left", x0, x1, y1, shade(color, 0.84)],
    ["right", y0, y1, x1, shade(color, 0.66)],
  ] as const;
  for (const [side, from, to, at, face] of sides) {
    if (kind === "sheets") {
      seams(
        ctx,
        ox,
        oy,
        side,
        from,
        to,
        at,
        z0,
        z1,
        shade(face, 0.9),
        0.07,
        0.25
      );
      panel(ctx, ox, oy, side, from, to, at, z0, z0 + 1, shade(face, 0.82));
    } else if (kind === "boards") {
      courses(
        ctx,
        ox,
        oy,
        side,
        from,
        to,
        at,
        z0,
        z1,
        shade(face, 0.86),
        1.4,
        0.25
      );
    } else if (kind === "bricks") {
      bricks(ctx, ox, oy, side, from, to, at, z0, z1, face);
    }
  }
  if (kind === "blocks") {
    ashlar(ctx, ox, oy, x0, y0, x1, y1, z0, z1, color, 2);
  }
}

// A chimney of a works: rings around it, a ladder up it, and a rail
// around the top
function stack(
  ctx: Ctx,
  ox: number,
  oy: number,
  x: number,
  y: number,
  radius: number,
  height: number,
  color: string
) {
  const rings: number[] = [];
  for (let z = 5; z < height - 3; z += 5) {
    rings.push(z);
  }
  hoops(ctx, ox, oy, x, y, radius, rings, shade(color, 0.74), 0.3);
  ladder(ctx, ox, oy, x, y + radius, 0, height);
  crownRail(ctx, ox, oy, x, y, radius * 1.15, height - 1.6, "#3a3d42", 1.6);
}

// A tank: plates riveted together, a ladder up its side, a rail around
// its top and a hatch in it
function tank(
  ctx: Ctx,
  ox: number,
  oy: number,
  x: number,
  y: number,
  radius: number,
  height: number,
  color: string,
  z0 = 0
) {
  const rings: number[] = [];
  for (let z = z0 + 4.5; z < z0 + height - 1; z += 4.5) {
    rings.push(z);
  }
  hoops(ctx, ox, oy, x, y, radius, rings, shade(color, 0.8), 0.3);
  staves(
    ctx,
    ox,
    oy,
    x,
    y,
    radius,
    z0,
    z0 + height,
    shade(color, 0.86),
    Math.max(5, Math.round(radius * 36)),
    0.25
  );
  ladder(ctx, ox, oy, x, y + radius, z0, z0 + height + 1.4);
  crownRail(ctx, ox, oy, x, y, radius * 0.94, z0 + height);
  disc(
    ctx,
    ox,
    oy,
    x - radius * 0.3,
    y - radius * 0.3,
    radius * 0.16,
    z0 + height,
    shade(color, 0.7)
  );
}

// Braces between the legs of something built of steel: a cross in every
// bay of the two sides of it that face the map
function bracing(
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
  every = 6
) {
  const dark = shade(color, 0.8);
  for (let z = z0; z < z1 - 0.5; z += every) {
    const top = Math.min(z1, z + every);
    line(
      ctx,
      ox,
      oy,
      [
        [x0, y1, z],
        [x1, y1, top],
      ],
      color,
      0.35
    );
    line(
      ctx,
      ox,
      oy,
      [
        [x1, y1, z],
        [x0, y1, top],
      ],
      color,
      0.35
    );
    line(
      ctx,
      ox,
      oy,
      [
        [x0, y1, top],
        [x1, y1, top],
      ],
      color,
      0.35
    );
    line(
      ctx,
      ox,
      oy,
      [
        [x1, y0, z],
        [x1, y1, top],
      ],
      dark,
      0.35
    );
    line(
      ctx,
      ox,
      oy,
      [
        [x1, y1, z],
        [x1, y0, top],
      ],
      dark,
      0.35
    );
    line(
      ctx,
      ox,
      oy,
      [
        [x1, y0, top],
        [x1, y1, top],
      ],
      dark,
      0.35
    );
  }
}

// A wheel with spokes, flat against a wall
function wheel(
  ctx: Ctx,
  ox: number,
  oy: number,
  side: "left" | "right",
  along: number,
  at: number,
  z: number,
  radius: number,
  color: string
) {
  const LONG = Math.hypot(HALF_W, HALF_H);
  const point = (angle: number, reach: number): [number, number, number] => {
    const a = along + (Math.cos(angle) * reach) / LONG;
    const height = z + Math.sin(angle) * reach;
    return side === "left" ? [a, at, height] : [at, a, height];
  };
  line(
    ctx,
    ox,
    oy,
    Array.from({ length: 19 }, (_, index) =>
      point((index / 18) * Math.PI * 2, radius)
    ),
    color,
    0.55
  );
  for (let index = 0; index < 6; index++) {
    const angle = (index / 6) * Math.PI * 2;
    line(ctx, ox, oy, [point(angle, 0), point(angle, radius)], color, 0.25);
  }
}

// Trunks, cut and stacked: three side by side and two on top of them,
// with their ends toward the left
function logs(
  ctx: Ctx,
  ox: number,
  oy: number,
  x: number,
  y: number,
  long: number,
  bark = "#8a5a33"
) {
  extra(() => {
    const thick = 0.05;
    for (const [row, count] of [
      [0, 3],
      [1, 2],
    ]) {
      for (let index = 0; index < count; index++) {
        const from = x + (index + row * 0.5) * thick;
        const z = row * 1.6;
        box(
          ctx,
          ox,
          oy,
          from,
          y,
          from + thick - 0.008,
          y + long,
          z,
          z + 1.6,
          bark
        );
        panel(
          ctx,
          ox,
          oy,
          "left",
          from + 0.006,
          from + thick - 0.014,
          y + long,
          z + 0.3,
          z + 1.3,
          "#dcc096"
        );
      }
    }
  });
}

// A truck that carries ore, a tractor or a digger: a body on wheels with
// a cab on it. It points along x.
function machine(
  ctx: Ctx,
  ox: number,
  oy: number,
  x: number,
  y: number,
  body: string,
  load?: string
) {
  extra(() => {
    box(ctx, ox, oy, x, y, x + 0.24, y + 0.12, 1, 2.6, "#3a3d42");
    box(ctx, ox, oy, x + 0.15, y + 0.01, x + 0.24, y + 0.11, 2.6, 6, body);
    panel(ctx, ox, oy, "left", x + 0.165, x + 0.225, y + 0.11, 3.8, 5.4, GLASS);
    panel(
      ctx,
      ox,
      oy,
      "right",
      y + 0.025,
      y + 0.095,
      x + 0.24,
      3.8,
      5.4,
      shade(GLASS, 0.75)
    );
    if (load) {
      box(ctx, ox, oy, x, y, x + 0.14, y + 0.12, 2.6, 4.6, body, load);
    } else {
      box(
        ctx,
        ox,
        oy,
        x + 0.01,
        y + 0.02,
        x + 0.14,
        y + 0.1,
        2.6,
        4,
        shade(body, 0.85)
      );
    }
    for (const at of [x + 0.02, x + 0.16]) {
      panel(ctx, ox, oy, "left", at, at + 0.06, y + 0.12, 0, 1.8, "#1f2023");
      panel(
        ctx,
        ox,
        oy,
        "left",
        at + 0.02,
        at + 0.04,
        y + 0.12,
        0.6,
        1.2,
        "#8d9399"
      );
    }
  });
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
    // Coal dust on the ground, and a track from the shaft to the heap
    for (const [x, y, size] of [
      [0.9, 0.3, 0.3],
      [1.1, 1.0, 0.36],
      [0.2, 0.86, 0.22],
      [1.2, 1.7, 0.2],
    ]) {
      lay(ctx, ox, oy, x, y, x + size, y + size * 0.7, "#6b6357");
    }
    track(ctx, ox, oy, 0.8, 0.5, 1.2, 0.6);
    box(ctx, ox, oy, 0.3, 0.3, 0.8, 0.8, 0, 12, "#9a9a9f");
    cladding(ctx, ox, oy, 0.3, 0.3, 0.8, 0.8, 0, 12, "#9a9a9f", "blocks");
    shutter(ctx, ox, oy, "right", 0.44, 0.66, 0.8, 0, 7, "#6f757c");
    louvre(ctx, ox, oy, "left", 0.4, 0.52, 0.8, 6.5, 9.5);
    inset(ctx, ox, oy, "left", 0.6, 0.72, 0.8, 0, 6, DOOR);
    railing(ctx, ox, oy, [
      [0.3, 0.8, 12],
      [0.8, 0.8, 12],
      [0.8, 0.3, 12],
    ]);
    box(ctx, ox, oy, 0.44, 0.44, 0.66, 0.66, 12, 38, "#5a5e66");
    bracing(ctx, ox, oy, 0.44, 0.44, 0.66, 0.66, 12, 38, "#2f3237", 6.5);
    ladder(ctx, ox, oy, 0.47, 0.66, 12, 38, "#c9ced4");
    box(ctx, ox, oy, 0.36, 0.47, 0.74, 0.63, 38, 41, "#33363b");
    // The wheels that the cables of the cage run over
    wheel(ctx, ox, oy, "left", 0.45, 0.63, 42.4, 2.6, "#1f2023");
    wheel(ctx, ox, oy, "left", 0.65, 0.63, 42.4, 2.6, "#1f2023");
    line(
      ctx,
      ox,
      oy,
      [
        [0.65, 0.63, 44.6],
        [1.0, 0.63, 12],
      ],
      "#1f2023",
      0.25
    );
    extra(() => {
      // Tubs of coal on the track
      for (const x of [0.86, 1.0]) {
        box(ctx, ox, oy, x, 0.51, x + 0.1, 0.59, 0.8, 3, "#55595f", "#232326");
      }
    });
    mound(ctx, ox, oy, 1.4, 0.6, 0.36, 15, "#2b2b2e");
    box(ctx, ox, oy, 0.3, 1.15, 1, 1.7, 0, 9, "#a8744c");
    cladding(ctx, ox, oy, 0.3, 1.15, 1, 1.7, 0, 9, "#a8744c", "boards");
    inset(ctx, ox, oy, "left", 0.4, 0.54, 1.7, 0, 6, DOOR);
    inset(ctx, ox, oy, "left", 0.66, 0.86, 1.7, 3, 6.5, GLASS);
    inset(ctx, ox, oy, "right", 1.3, 1.52, 1, 3, 6.5, GLASS);
    lamp(ctx, ox, oy, "left", 0.6, 1.7, 6);
    gableRoof(ctx, ox, oy, 0.26, 1.11, 1.04, 1.74, 9, 6, "#5c5f66", "#a8744c");
    vent(ctx, ox, oy, 0.5, 1.43, 14.2, 2.6);
    mound(ctx, ox, oy, 1.45, 1.45, 0.3, 11, "#39393d");
    barrel(ctx, ox, oy, 1.1, 1.3, "#6f757c");
    barrel(ctx, ox, oy, 1.1, 1.4, "#8a5f4c");
    crate(ctx, ox, oy, 1.08, 1.54, 0.1);
    lorry(ctx, ox, oy, 0.5, 1.8, true, "#c8553d", "#2b2b2e");
    lamppost(ctx, ox, oy, 1.86, 1.06, 10);
    fenced(ctx, ox, oy, "#5f5a52");
  },

  power_station(ctx, ox, oy) {
    ground(ctx, ox, oy, "#a3a39e");
    paved(ctx, ox, oy, "#a3a39e");
    for (const x of [0.45, 0.95]) {
      cylinder(ctx, ox, oy, x, 0.42, 0.12, 0, 40, "#c2b9ae");
      cylinder(ctx, ox, oy, x, 0.42, 0.12, 40, 44, "#c8553d");
      cylinder(ctx, ox, oy, x, 0.42, 0.12, 44, 48, "#c2b9ae", "#4a4a4a");
      stack(ctx, ox, oy, x, 0.42, 0.12, 48, "#c2b9ae");
    }
    cylinder(ctx, ox, oy, 1.52, 0.52, 0.3, 0, 26, "#dcd8cf", "#8f8b84");
    // The tower that cools the water: ribs up it, and steam inside
    staves(ctx, ox, oy, 1.52, 0.52, 0.3, 0, 26, "#c2beb5", 16, 0.3);
    hoops(ctx, ox, oy, 1.52, 0.52, 0.3, [3, 24.4], "#a9a59c", 0.5);
    disc(ctx, ox, oy, 1.52, 0.52, 0.24, 26, "#6f6b64");
    disc(ctx, ox, oy, 1.5, 0.5, 0.16, 26, "#e9e7e2");
    ladder(ctx, ox, oy, 1.52, 0.82, 0, 26);
    box(ctx, ox, oy, 0.2, 0.9, 1.2, 1.8, 0, 22, "#cdc8be", "#aeb3b8");
    cladding(ctx, ox, oy, 0.2, 0.9, 1.2, 1.8, 0, 22, "#cdc8be");
    band(ctx, ox, oy, 0.2, 0.9, 1.2, 1.8, 20.6, 22, "#3f8fbf");
    windowBand(ctx, ox, oy, "left", 0.3, 1.1, 1.8, 12, 17, GLASS);
    windowBand(ctx, ox, oy, "right", 1, 1.7, 1.2, 12, 17, GLASS);
    shutter(ctx, ox, oy, "left", 0.34, 0.62, 1.8, 0, 8.5);
    inset(ctx, ox, oy, "left", 0.72, 0.82, 1.8, 0, 6, DOOR);
    louvre(ctx, ox, oy, "left", 0.9, 1.1, 1.8, 3, 7);
    signboard(
      ctx,
      ox,
      oy,
      "left",
      0.36,
      0.6,
      1.8,
      9.2,
      11,
      "#f3f0e8",
      "#3f8fbf"
    );
    deck(ctx, ox, oy, 0.2, 0.9, 1.2, 1.8, 22, "#aeb3b8");
    for (const x of [0.3, 0.6, 0.9]) {
      skylight(ctx, ox, oy, x, 1.0, x + 0.2, 1.24, 22);
      vent(ctx, ox, oy, x + 0.1, 1.62, 22, 2.4);
    }
    cooler(ctx, ox, oy, 0.34, 1.36, 22, 0.14);
    cooler(ctx, ox, oy, 0.7, 1.36, 22, 0.14);
    // The pipes that carry the smoke to the chimneys
    extra(() => {
      for (const x of [0.4, 0.9]) {
        box(ctx, ox, oy, x, 0.5, x + 0.1, 0.92, 24, 27, "#8d9399");
      }
    });
    box(ctx, ox, oy, 1.2, 1.1, 1.8, 1.8, 0, 13, "#b8b2a8", "#9da2a7");
    cladding(ctx, ox, oy, 1.2, 1.1, 1.8, 1.8, 0, 13, "#b8b2a8");
    inset(ctx, ox, oy, "right", 1.2, 1.36, 1.8, 0, 6, DOOR);
    inset(ctx, ox, oy, "right", 1.46, 1.72, 1.8, 6.5, 10, GLASS);
    inset(ctx, ox, oy, "left", 1.3, 1.7, 1.8, 6.5, 10, GLASS);
    deck(ctx, ox, oy, 1.2, 1.1, 1.8, 1.8, 13, "#9da2a7");
    extra(() => {
      // Transformers, with the wires that the power leaves through
      for (const y of [1.2, 1.44]) {
        box(ctx, ox, oy, 1.34, y, 1.56, y + 0.16, 13, 16, "#6f757c");
        seams(
          ctx,
          ox,
          oy,
          "left",
          1.34,
          1.56,
          y + 0.16,
          13,
          16,
          "#4a4f57",
          0.03,
          0.3
        );
        for (const x of [1.38, 1.45, 1.52]) {
          cylinder(ctx, ox, oy, x, y + 0.08, 0.012, 16, 18.5, "#e9e7df");
        }
      }
      line(
        ctx,
        ox,
        oy,
        [
          [1.38, 1.28, 18.5],
          [1.38, 1.52, 18.5],
          [1.9, 1.9, 24],
        ],
        "#3a3d42",
        0.25
      );
    });
    car(ctx, ox, oy, 0.3, 1.84, true, "#c8553d");
    car(ctx, ox, oy, 0.52, 1.84, true, "#e9e7df");
    lamppost(ctx, ox, oy, 1.88, 1.0, 11);
    fenced(ctx, ox, oy);
  },

  forest(ctx, ox, oy, rng) {
    ground(ctx, ox, oy, shade(look.wooded, 0.9));
    drawTrees(ctx, ox, oy, rng, 16, 2, (x, y) => x < 1.1 || y < 1.1);
    // Stumps where trees were felled, and a path to the hut
    for (const [x, y] of [
      [1.22, 1.2],
      [1.5, 1.14],
      [1.76, 1.22],
      [1.14, 1.5],
      [1.16, 1.78],
    ]) {
      extra(() => {
        cylinder(ctx, ox, oy, x, y, 0.035, 0, 1.4, "#7a5236", "#d9b98c");
      });
    }
    lay(ctx, ox, oy, 1.82, 1.48, 1.96, 1.58, shade(look.wooded, 0.78));
    box(ctx, ox, oy, 1.3, 1.35, 1.78, 1.75, 0, 7, "#9a6a3e");
    cladding(ctx, ox, oy, 1.3, 1.35, 1.78, 1.75, 0, 7, "#9a6a3e", "boards");
    inset(ctx, ox, oy, "right", 1.48, 1.6, 1.78, 0, 5, DOOR);
    inset(ctx, ox, oy, "left", 1.42, 1.62, 1.75, 2.5, 5.5, GLASS);
    gableRoof(ctx, ox, oy, 1.26, 1.31, 1.82, 1.79, 7, 6, "#5b3d24", "#9a6a3e");
    extra(() => chimney(ctx, ox, oy, 1.4, 1.62, 9, 15));
    logs(ctx, ox, oy, 1.28, 1.8, 0.14);
    logs(ctx, ox, oy, 1.48, 1.8, 0.14);
    extra(() => {
      // An axe in a block, by the door
      cylinder(ctx, ox, oy, 1.88, 1.7, 0.03, 0, 1.6, "#7a5236", "#d9b98c");
      line(
        ctx,
        ox,
        oy,
        [
          [1.88, 1.7, 1.6],
          [1.92, 1.66, 4.6],
        ],
        "#6b4a2b",
        0.4
      );
    });
  },

  sawmill(ctx, ox, oy) {
    ground(ctx, ox, oy, "#b9a27c");
    // Sawdust, and the ruts of carts
    for (const [x, y, size] of [
      [1.1, 1.1, 0.3],
      [0.3, 1.82, 0.4],
      [1.5, 1.82, 0.3],
    ]) {
      lay(ctx, ox, oy, x, y, x + size, y + size * 0.4, "#c9b48c");
    }
    box(ctx, ox, oy, 0.25, 0.3, 1.75, 1, 0, 12, "#bb8754");
    cladding(ctx, ox, oy, 0.25, 0.3, 1.75, 1, 0, 12, "#bb8754", "boards");
    windowBand(ctx, ox, oy, "left", 0.5, 1.5, 1, 0, 8, "#6b4a2b");
    extra(() => {
      // The saw shows through the open doors: a blade, and a trunk on its
      // way through it
      panel(ctx, ox, oy, "left", 0.72, 1.28, 1, 0, 7.4, "#2f2418");
      box(ctx, ox, oy, 0.74, 1.0, 1.26, 1.06, 1.6, 3, "#a87446", "#dcc096");
      wheel(ctx, ox, oy, "left", 1.0, 1.0, 4.4, 2.6, "#c9ced4");
    });
    inset(ctx, ox, oy, "right", 0.5, 0.8, 1.75, 5, 9, GLASS);
    gableRoof(ctx, ox, oy, 0.2, 0.25, 1.8, 1.05, 12, 9, "#7a4b2a", "#bb8754");
    box(ctx, ox, oy, 0.25, 1.3, 1.05, 1.48, 0, 4, "#8a5a33", "#a87446");
    box(ctx, ox, oy, 0.25, 1.56, 1.05, 1.74, 0, 4, "#7a4f2c", "#9b693e");
    extra(() => {
      // Each stack is planks, with sticks between the layers
      for (const [y, side, top] of [
        [1.3, "#8a5a33", "#a87446"],
        [1.56, "#7a4f2c", "#9b693e"],
      ] as const) {
        for (let x = 0.33; x < 1.05; x += 0.08) {
          line(
            ctx,
            ox,
            oy,
            [
              [x, y, 4],
              [x, y + 0.18, 4],
            ],
            shade(top, 0.82),
            0.25
          );
        }
        courses(
          ctx,
          ox,
          oy,
          "left",
          0.25,
          1.05,
          y + 0.18,
          0,
          4,
          shade(side, 0.6),
          1,
          0.3
        );
        for (let from = y + 0.01; from < y + 0.17; from += 0.034) {
          for (const z of [0.2, 1.2, 2.2, 3.2]) {
            panel(
              ctx,
              ox,
              oy,
              "right",
              from,
              from + 0.024,
              1.05,
              z,
              z + 0.6,
              "#dcc096"
            );
          }
        }
      }
    });
    cylinder(ctx, ox, oy, 1.28, 1.3, 0.07, 0, 24, "#6f6f73", "#3c3c3f");
    stack(ctx, ox, oy, 1.28, 1.3, 0.07, 24, "#6f6f73");
    box(ctx, ox, oy, 1.36, 1.3, 1.82, 1.76, 0, 9, "#dccdaa", "#8a6a4c");
    // A bin of sawdust, built of boards
    cladding(ctx, ox, oy, 1.36, 1.3, 1.82, 1.76, 0, 9, "#dccdaa", "boards");
    for (const along of [1.36, 1.59, 1.8]) {
      panel(ctx, ox, oy, "left", along, along + 0.02, 1.76, 0, 9, "#a8946c");
    }
    logs(ctx, ox, oy, 1.1, 1.52, 0.3);
    logs(ctx, ox, oy, 0.06, 1.3, 0.4);
    machine(ctx, ox, oy, 1.3, 1.82, "#e2a52b");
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
    // A yard of trodden earth in front of the barn, with a fence around
    // both fields
    lay(ctx, ox, oy, 0.2, 0.84, 1.02, 1.04, "#b9a06a");
    lay(ctx, ox, oy, 0.98, 0.2, 1.06, 1.04, "#b9a06a");
    fence(ctx, ox, oy, 1.1, 0.92, 1.88, 0.92, "#8a6642", 2.2);
    fence(ctx, ox, oy, 0.92, 1.1, 0.92, 1.88, "#8a6642", 2.2);
    box(ctx, ox, oy, 0.25, 0.25, 0.95, 0.8, 0, 11, "#b5412f");
    cladding(ctx, ox, oy, 0.25, 0.25, 0.95, 0.8, 0, 11, "#b5412f", "boards");
    windowBand(ctx, ox, oy, "left", 0.5, 0.7, 0.8, 0, 7, "#f1e7d6");
    extra(() => {
      // The doors of the barn: red boards in a white frame, with a cross
      // of white across each
      const red = shade("#b5412f", 0.9);
      panel(ctx, ox, oy, "left", 0.515, 0.595, 0.8, 0.4, 6.5, red);
      panel(ctx, ox, oy, "left", 0.605, 0.685, 0.8, 0.4, 6.5, red);
      for (const from of [0.515, 0.605]) {
        line(
          ctx,
          ox,
          oy,
          [
            [from, 0.8, 0.4],
            [from + 0.08, 0.8, 6.5],
          ],
          "#f1e7d6",
          0.4
        );
        line(
          ctx,
          ox,
          oy,
          [
            [from + 0.08, 0.8, 0.4],
            [from, 0.8, 6.5],
          ],
          "#f1e7d6",
          0.4
        );
      }
      // Where the hay goes in, up under the roof
      panel(ctx, ox, oy, "right", 0.47, 0.58, 0.95, 11.5, 14.5, "#3a2a22");
      panel(ctx, ox, oy, "right", 0.48, 0.57, 0.95, 11.5, 12.8, "#e2c25a");
    });
    inset(ctx, ox, oy, "left", 0.32, 0.42, 0.8, 3.5, 6.5, GLASS);
    inset(ctx, ox, oy, "left", 0.78, 0.88, 0.8, 3.5, 6.5, GLASS);
    inset(ctx, ox, oy, "right", 0.34, 0.44, 0.95, 3.5, 6.5, GLASS);
    inset(ctx, ox, oy, "right", 0.62, 0.72, 0.95, 3.5, 6.5, GLASS);
    gableRoof(ctx, ox, oy, 0.2, 0.2, 1, 0.85, 11, 8, "#544c49", "#b5412f");
    extra(() => {
      // A vane on the ridge, and bales of hay in the yard
      const { px, py } = spot(ox, oy, 0.6, 0.52);
      ctx.strokeStyle = ink("#2f3237");
      ctx.lineWidth = 0.4;
      ctx.beginPath();
      ctx.moveTo(px, py - 19);
      ctx.lineTo(px, py - 24);
      ctx.moveTo(px - 2.4, py - 22.6);
      ctx.lineTo(px + 2.4, py - 22.6);
      ctx.stroke();
      for (const [x, y] of [
        [0.3, 0.9],
        [0.42, 0.9],
        [0.36, 0.9],
      ]) {
        const z = x === 0.36 ? 2.6 : 0;
        box(
          ctx,
          ox,
          oy,
          x,
          y,
          x + 0.1,
          y + 0.08,
          z,
          z + 2.6,
          "#d8b84a",
          "#e6cc6a"
        );
      }
    });
    // The trough and the hens are behind the silo, and the tractor stands
    // beside it
    machine(ctx, ox, oy, 0.95, 1.5, "#3f8a3a");
    extra(() => {
      box(ctx, ox, oy, 1.0, 0.6, 1.05, 0.8, 0, 1.4, "#8a6642", "#74b6e6");
      for (const [x, y] of [
        [1.02, 0.94],
        [0.9, 0.98],
        [1.04, 0.3],
      ]) {
        const { px, py } = spot(ox, oy, x, y);
        oval(ctx, px, py - 0.8, 1, 0.8, "#f4f1ea");
        oval(ctx, px + 0.8, py - 1.5, 0.4, 0.4, "#c8553d");
      }
    });
    cylinder(ctx, ox, oy, 1.4, 1.42, 0.19, 0, 24, "#dcdcd6", "#b9bcc0");
    // The silo: rings around it, a ladder up it, and a roof like a cap
    hoops(ctx, ox, oy, 1.4, 1.42, 0.19, [4, 8, 12, 16, 20], "#b0b3b0", 0.35);
    staves(ctx, ox, oy, 1.4, 1.42, 0.19, 0, 24, "#c6c8c2", 7, 0.25);
    coneCap(ctx, ox, oy, 1.4, 1.42, 0.2, 24, 6, "#a9adb2");
    ladder(ctx, ox, oy, 1.4, 1.61, 0, 24);
  },

  factory(ctx, ox, oy) {
    ground(ctx, ox, oy, "#a8a49c");
    paved(ctx, ox, oy, "#a8a49c");
    cylinder(ctx, ox, oy, 0.45, 0.35, 0.1, 0, 44, "#a4614a", "#4a3a35");
    stack(ctx, ox, oy, 0.45, 0.35, 0.1, 44, "#a4614a");
    cylinder(ctx, ox, oy, 1.5, 0.45, 0.22, 0, 14, "#d2d6d9");
    tank(ctx, ox, oy, 1.5, 0.45, 0.22, 14, "#d2d6d9");
    box(ctx, ox, oy, 0.2, 0.6, 1.3, 1.8, 0, 18, "#b56b4d", "#8e9296");
    cladding(ctx, ox, oy, 0.2, 0.6, 1.3, 1.8, 0, 18, "#b56b4d", "bricks");
    for (const z of [4, 11]) {
      windowBand(ctx, ox, oy, "left", 0.3, 1.2, 1.8, z, z + 4, GLASS);
      windowBand(ctx, ox, oy, "right", 0.7, 1.7, 1.3, z, z + 4, GLASS);
    }
    band(ctx, ox, oy, 0.2, 0.6, 1.3, 1.8, 16.6, 18, "#e9dcc3");
    inset(ctx, ox, oy, "left", 0.52, 0.66, 1.8, 0, 7, DOOR);
    signboard(
      ctx,
      ox,
      oy,
      "left",
      0.42,
      0.76,
      1.8,
      8.4,
      10.4,
      "#2f3237",
      "#e9dcc3"
    );
    // A roof of glass in rows, so that light falls on the machines
    deck(ctx, ox, oy, 0.2, 0.6, 1.3, 1.8, 18, "#8e9296");
    for (const y of [0.72, 1.0, 1.28, 1.56]) {
      skylight(ctx, ox, oy, 0.32, y, 1.18, y + 0.14, 18);
    }
    vent(ctx, ox, oy, 0.26, 1.74, 18, 2.6);
    vent(ctx, ox, oy, 1.24, 0.66, 18, 2.6);
    box(ctx, ox, oy, 1.3, 0.95, 1.82, 1.8, 0, 11, "#c79274", "#9a9ea2");
    cladding(ctx, ox, oy, 1.3, 0.95, 1.82, 1.8, 0, 11, "#c79274", "bricks");
    // Where lorries are loaded
    shutter(ctx, ox, oy, "right", 1.06, 1.3, 1.82, 0, 7);
    shutter(ctx, ox, oy, "right", 1.42, 1.66, 1.82, 0, 7);
    inset(ctx, ox, oy, "left", 1.4, 1.72, 1.8, 4, 8, GLASS);
    deck(ctx, ox, oy, 1.3, 0.95, 1.82, 1.8, 11, "#9a9ea2");
    cooler(ctx, ox, oy, 1.4, 1.1, 11, 0.13);
    cooler(ctx, ox, oy, 1.4, 1.34, 11, 0.13);
    vent(ctx, ox, oy, 1.7, 1.66, 11);
    pallets(ctx, ox, oy, 1.84, 0.76, 2, "#c9a36b", 0.1);
    pallets(ctx, ox, oy, 1.72, 0.76, 1, "#b9c2ca", 0.1);
    lorry(ctx, ox, oy, 1.4, 1.84, true, "#3f8fbf");
    barrel(ctx, ox, oy, 1.86, 0.3, "#3f8fbf");
    barrel(ctx, ox, oy, 1.86, 0.4, "#c8553d");
    lamppost(ctx, ox, oy, 1.9, 0.98, 10);
    fenced(ctx, ox, oy);
  },

  oil_wells(ctx, ox, oy) {
    ground(ctx, ox, oy, "#a0957a");
    const spots: [number, number][] = [
      [0.5, 0.5],
      [1.45, 0.7],
      [0.8, 1.45],
    ];
    for (const [x, y] of spots) {
      const px = ox + (x - y) * HALF_W;
      const py = oy + (x + y) * HALF_H;
      ctx.beginPath();
      ctx.ellipse(px + 6, py + 3, 9, 4, 0, 0, Math.PI * 2);
      ctx.fillStyle = ink("rgba(20, 20, 24, 0.55)");
      ctx.fill();
      derrick(ctx, px, py, 30);
      extra(() => {
        // The engine at the foot of every derrick, and its pipe
        box(
          ctx,
          ox,
          oy,
          x + 0.1,
          y - 0.06,
          x + 0.26,
          y + 0.06,
          0,
          3,
          "#8a5f4c",
          "#6f757c"
        );
        cylinder(ctx, ox, oy, x + 0.18, y, 0.03, 3, 5, "#3a3d42");
        cylinder(ctx, ox, oy, x, y, 0.035, 0, 2.2, "#c8553d");
      });
    }
    // Pipes on the ground, from the wells to the tanks
    for (const [x0, y0, x1, y1] of [
      [0.5, 0.56, 0.53, 1.06],
      [0.5, 1.03, 1.2, 1.06],
      [1.45, 0.76, 1.48, 1.2],
      [0.86, 1.48, 1.2, 1.51],
    ]) {
      lay(ctx, ox, oy, x0, y0, x1, y1, "#5f6368");
    }
    extra(() => {
      for (const [x, y] of [
        [1.3, 1.02],
        [1.06, 1.5],
      ]) {
        cylinder(ctx, ox, oy, x, y, 0.12, 0, 9, "#d2d6d9");
        tank(ctx, ox, oy, x, y, 0.12, 9, "#d2d6d9");
      }
    });
    box(ctx, ox, oy, 1.35, 1.35, 1.75, 1.7, 0, 7, "#c9c2b2", "#7d8187");
    cladding(ctx, ox, oy, 1.35, 1.35, 1.75, 1.7, 0, 7, "#c9c2b2");
    inset(ctx, ox, oy, "left", 1.42, 1.54, 1.7, 0, 5.4, DOOR);
    inset(ctx, ox, oy, "right", 1.42, 1.62, 1.75, 2.5, 5.2, GLASS);
    deck(ctx, ox, oy, 1.35, 1.35, 1.75, 1.7, 7, "#7d8187");
    vent(ctx, ox, oy, 1.48, 1.46, 7);
    for (const [x, y, color] of [
      [0.2, 1.7, "#c8553d"],
      [0.3, 1.74, "#3f8fbf"],
      [0.22, 1.82, "#c8553d"],
      [0.34, 1.84, "#6f757c"],
    ] as const) {
      barrel(ctx, ox, oy, x, y, color);
    }
    lorry(ctx, ox, oy, 1.84, 1.3, false, "#e2a52b", "#c9ced4");
    fenced(ctx, ox, oy, "#6b6252", [0.2, 0.5]);
  },

  refinery(ctx, ox, oy) {
    ground(ctx, ox, oy, "#a2a29d");
    paved(ctx, ox, oy, "#a2a29d");
    extra(() => {
      // A low wall around every tank, to hold what spills
      for (const [x, y, radius] of [
        [0.5, 0.5, 0.32],
        [1.38, 0.45, 0.27],
        [0.5, 1.4, 0.3],
      ]) {
        pool(ctx, ox, oy, x, y, radius + 0.1, "#8f8f8a", ROUND);
        pool(ctx, ox, oy, x, y, radius + 0.07, "#b3b3ad", ROUND);
      }
    });
    // Pipes on the ground, from tank to tank
    for (const [x0, y0, x1, y1] of [
      [0.82, 0.48, 1.1, 0.51],
      [0.5, 0.82, 0.53, 1.1],
      [0.8, 1.38, 1.26, 1.41],
      [1.36, 0.72, 1.39, 1.2],
      [0.84, 1.44, 1.26, 1.47],
    ]) {
      lay(ctx, ox, oy, x0, y0, x1, y1, "#5f6368");
    }
    cylinder(ctx, ox, oy, 0.5, 0.5, 0.32, 0, 16, "#e6e6e1");
    tank(ctx, ox, oy, 0.5, 0.5, 0.32, 16, "#e6e6e1");
    cylinder(ctx, ox, oy, 1.38, 0.45, 0.27, 0, 20, "#d2d6d9");
    tank(ctx, ox, oy, 1.38, 0.45, 0.27, 20, "#d2d6d9");
    cylinder(ctx, ox, oy, 0.5, 1.4, 0.3, 0, 14, "#ebe6d8");
    tank(ctx, ox, oy, 0.5, 1.4, 0.3, 14, "#ebe6d8");
    hoops(ctx, ox, oy, 0.5, 1.4, 0.3, [10.4, 11.6], "#c8553d", 0.6);
    box(ctx, ox, oy, 0.86, 0.9, 1.2, 1.08, 0, 5, "#7d8187");
    extra(() => {
      // Pumps, with a pipe out of the top of each, and pipes on a rack
      // from here to the column
      for (const x of [0.92, 1.03, 1.14]) {
        cylinder(ctx, ox, oy, x, 0.99, 0.03, 5, 7.5, "#3f8fbf");
      }
      for (const y of [1.12, 1.17, 1.22]) {
        box(
          ctx,
          ox,
          oy,
          0.86,
          y,
          1.26,
          y + 0.03,
          6,
          7.2,
          y === 1.17 ? "#c8553d" : "#c9ced4"
        );
      }
      for (const x of [0.88, 1.06, 1.22]) {
        box(ctx, ox, oy, x, 1.12, x + 0.02, 1.25, 0, 6, "#55595f");
      }
    });
    cylinder(ctx, ox, oy, 1.36, 1.3, 0.11, 0, 44, "#b9bec4");
    cylinder(ctx, ox, oy, 1.36, 1.3, 0.11, 30, 33, "#c8553d");
    // The column: a gallery around it at every few floors, and a ladder
    // from one to the next
    hoops(ctx, ox, oy, 1.36, 1.3, 0.11, [6, 18, 24, 38], "#8d9399", 0.3);
    for (const z of [12, 28, 42]) {
      disc(ctx, ox, oy, 1.36, 1.3, 0.16, z, "#6f757c");
      extra(() => {
        cylinder(ctx, ox, oy, 1.36, 1.3, 0.11, z, z + 2, "#b9bec4");
      });
      hoops(ctx, ox, oy, 1.36, 1.3, 0.16, [z + 0.9, z + 1.8], "#3a3d42", 0.3);
    }
    ladder(ctx, ox, oy, 1.36, 1.41, 0, 44);
    cylinder(ctx, ox, oy, 1.68, 1.52, 0.08, 0, 34, "#a7adb4");
    hoops(ctx, ox, oy, 1.68, 1.52, 0.08, [6, 12, 18, 24, 30], "#7d8187", 0.3);
    ladder(ctx, ox, oy, 1.68, 1.6, 0, 34);
    const flameX = ox + (1.68 - 1.52) * HALF_W;
    const flameY = oy + (1.68 + 1.52) * HALF_H - 34;
    ctx.beginPath();
    ctx.moveTo(flameX - 3, flameY);
    ctx.quadraticCurveTo(flameX - 1, flameY - 5, flameX, flameY - 9);
    ctx.quadraticCurveTo(flameX + 2, flameY - 4, flameX + 3, flameY);
    ctx.closePath();
    ctx.fillStyle = ink("#f59e0b");
    ctx.fill();
    extra(() => {
      // The flame is lighter in the middle
      ctx.beginPath();
      ctx.moveTo(flameX - 1.4, flameY);
      ctx.quadraticCurveTo(flameX - 0.4, flameY - 3, flameX, flameY - 5.5);
      ctx.quadraticCurveTo(flameX + 1, flameY - 2.4, flameX + 1.4, flameY);
      ctx.closePath();
      ctx.fillStyle = ink("#fde68a");
      ctx.fill();
      // The control room, and a tanker being filled
      box(ctx, ox, oy, 1.06, 1.6, 1.4, 1.84, 0, 6, "#d9d4c6", "#8e9296");
    });
    inset(ctx, ox, oy, "left", 1.1, 1.18, 1.84, 0, 4.6, DOOR);
    inset(ctx, ox, oy, "left", 1.22, 1.36, 1.84, 2.2, 4.6, GLASS);
    inset(ctx, ox, oy, "right", 1.64, 1.8, 1.4, 2.2, 4.6, GLASS);
    lorry(ctx, ox, oy, 1.84, 0.84, false, "#c8553d", "#c9ced4");
    for (const [x, y, color] of [
      [0.16, 1.82, "#c8553d"],
      [0.26, 1.84, "#3f8fbf"],
      [0.9, 1.84, "#6f757c"],
    ] as const) {
      barrel(ctx, ox, oy, x, y, color);
    }
    lamppost(ctx, ox, oy, 0.96, 0.84, 11);
    fenced(ctx, ox, oy, "#7f858c", [0.5, 0.78]);
  },

  gold_mine(ctx, ox, oy) {
    ground(ctx, ox, oy, "#9c8f7a");
    mound(ctx, ox, oy, 0.55, 0.55, 0.42, 22, "#8a7c66");
    // The way into the hill
    track(ctx, ox, oy, 0.72, 0.96, 0.8, 1.2);
    track(ctx, ox, oy, 0.72, 1.12, 1.3, 1.2);
    box(ctx, ox, oy, 0.62, 0.86, 0.9, 0.96, 0, 9, "#6b4a2b", "#4a3a2c");
    windowBand(ctx, ox, oy, "left", 0.68, 0.84, 0.96, 0, 7, "#1f1c1a");
    // The props that hold the roof of the tunnel up, and a lamp over it
    for (const along of [0.63, 0.855]) {
      panel(ctx, ox, oy, "left", along, along + 0.03, 0.96, 0, 8.4, "#8a6642");
    }
    panel(ctx, ox, oy, "left", 0.62, 0.9, 0.96, 7.2, 8.6, "#9b7650");
    lamp(ctx, ox, oy, "left", 0.76, 0.96, 6.4);
    extra(() => {
      // A tub of ore on its way out
      box(ctx, ox, oy, 0.73, 1.02, 0.79, 1.12, 0.8, 3, "#55595f", "#e2b93b");
    });
    // The winding tower over the shaft
    box(ctx, ox, oy, 1.3, 0.4, 1.62, 0.72, 0, 14, "#a58a66");
    cladding(ctx, ox, oy, 1.3, 0.4, 1.62, 0.72, 0, 14, "#a58a66", "boards");
    inset(ctx, ox, oy, "left", 1.4, 1.52, 0.72, 0, 6, DOOR);
    inset(ctx, ox, oy, "right", 0.48, 0.64, 1.62, 7, 11, GLASS);
    box(ctx, ox, oy, 1.38, 0.48, 1.54, 0.64, 14, 40, "#55595f");
    bracing(ctx, ox, oy, 1.38, 0.48, 1.54, 0.64, 14, 40, "#2f3237", 6.5);
    ladder(ctx, ox, oy, 1.41, 0.64, 14, 40, "#c9ced4");
    cylinder(ctx, ox, oy, 1.46, 0.56, 0.12, 40, 43, "#3a3d42");
    wheel(ctx, ox, oy, "left", 1.46, 0.64, 44.4, 2.6, "#1f2023");
    box(ctx, ox, oy, 0.3, 1.25, 0.95, 1.7, 0, 9, "#b08a5e");
    cladding(ctx, ox, oy, 0.3, 1.25, 0.95, 1.7, 0, 9, "#b08a5e", "boards");
    inset(ctx, ox, oy, "left", 0.38, 0.5, 1.7, 0, 6, DOOR);
    inset(ctx, ox, oy, "left", 0.62, 0.84, 1.7, 3, 6.5, GLASS);
    inset(ctx, ox, oy, "right", 1.36, 1.56, 0.95, 3, 6.5, GLASS);
    lamp(ctx, ox, oy, "left", 0.55, 1.7, 6);
    gableRoof(ctx, ox, oy, 0.26, 1.21, 0.99, 1.74, 9, 6, "#6a5a4a", "#b08a5e");
    extra(() => chimney(ctx, ox, oy, 0.4, 1.5, 11, 17));
    extra(() => {
      // A trough that the ore is washed in, on legs, with water in it
      box(ctx, ox, oy, 1.04, 1.3, 1.1, 1.8, 2.4, 3.6, "#8a6642", "#74b6e6");
      for (const y of [1.32, 1.54, 1.76]) {
        box(ctx, ox, oy, 1.05, y, 1.09, y + 0.02, 0, 2.4, "#6b4a2b");
      }
    });
    mound(ctx, ox, oy, 1.45, 1.45, 0.26, 9, "#e2b93b");
    mound(ctx, ox, oy, 1.6, 1.2, 0.16, 6, "#f0cf5a");
    extra(() => {
      // Nuggets that catch the light, a pick and a shovel
      for (const [x, y, z] of [
        [1.4, 1.42, 6],
        [1.52, 1.5, 4.4],
        [1.36, 1.56, 2.6],
        [1.6, 1.22, 3.4],
      ]) {
        const { px, py } = spot(ox, oy, x, y);
        oval(ctx, px, py - z, 0.7, 0.5, "#fff3b0");
      }
      for (const [x, y] of [
        [1.78, 1.5],
        [1.82, 1.56],
      ]) {
        line(
          ctx,
          ox,
          oy,
          [
            [x, y, 0],
            [x - 0.04, y - 0.04, 5],
          ],
          "#6b4a2b",
          0.4
        );
      }
    });
    crate(ctx, ox, oy, 1.7, 1.74, 0.1);
    crate(ctx, ox, oy, 1.58, 1.78, 0.08);
    barrel(ctx, ox, oy, 0.2, 1.84, "#8a6642");
    lamppost(ctx, ox, oy, 1.88, 0.9, 10);
  },

  bank(ctx, ox, oy) {
    ground(ctx, ox, oy, "#b9b5ab");
    flat(ctx, ox, oy, 0.2, 1.5, 1.8, 1.9, "#cdc8bc");
    paved(ctx, ox, oy, "#b9b5ab");
    joints(ctx, ox, oy, 0.2, 1.5, 1.8, 1.9, "#bdb8ac", 0.1);
    // Steps up to a front of columns under a pediment
    box(ctx, ox, oy, 0.22, 0.22, 1.78, 1.52, 0, 3, "#d8d2c4");
    for (const z of [1, 2]) {
      line(
        ctx,
        ox,
        oy,
        [
          [0.22, 1.52, z],
          [1.78, 1.52, z],
          [1.78, 0.22, z],
        ],
        "#a8a294",
        0.3
      );
    }
    box(ctx, ox, oy, 0.3, 0.3, 1.7, 1.4, 3, 26, "#ece5d3");
    ashlar(ctx, ox, oy, 0.3, 0.3, 1.7, 1.4, 3, 26, "#ece5d3", 2.9);
    for (let column = 0; column < 6; column++) {
      const x = 0.4 + column * 0.22;
      windowBand(ctx, ox, oy, "left", x, x + 0.1, 1.4, 5, 22, "#b9ae97");
      // Every column is grooved, and stands on a block and under one
      panel(ctx, ox, oy, "left", x, x + 0.1, 1.4, 5, 22, "#ddd5c0");
      seams(
        ctx,
        ox,
        oy,
        "left",
        x,
        x + 0.1,
        1.4,
        6.4,
        20.6,
        "#b3a88f",
        0.02,
        0.3
      );
      panel(
        ctx,
        ox,
        oy,
        "left",
        x - 0.015,
        x + 0.115,
        1.4,
        20.6,
        22.2,
        "#f4eedf"
      );
      panel(
        ctx,
        ox,
        oy,
        "left",
        x - 0.015,
        x + 0.115,
        1.4,
        4.4,
        6.2,
        "#f4eedf"
      );
    }
    windowBand(ctx, ox, oy, "left", 0.9, 1.1, 1.4, 3, 14, "#5a4632");
    extra(() => {
      // The doors: two leaves of bronze, with a window over them
      panel(ctx, ox, oy, "left", 0.9, 1.1, 1.4, 11.4, 14, "#8fb4cc");
      panel(ctx, ox, oy, "left", 0.995, 1.005, 1.4, 3, 14, "#2f2418");
      for (const from of [0.915, 1.015]) {
        for (const z of [3.8, 7.4]) {
          panel(
            ctx,
            ox,
            oy,
            "left",
            from,
            from + 0.07,
            1.4,
            z,
            z + 2.8,
            "#7a6245"
          );
        }
      }
      panel(ctx, ox, oy, "left", 0.86, 1.14, 1.4, 14, 15.2, "#f4eedf");
    });
    for (const z of [7, 16]) {
      windowBand(ctx, ox, oy, "right", 0.42, 1.28, 1.7, z, z + 5, GLASS);
      // Piers of stone between the windows
      for (const along of [0.62, 0.84, 1.06]) {
        panel(
          ctx,
          ox,
          oy,
          "right",
          along,
          along + 0.04,
          1.7,
          z - 0.4,
          z + 5.4,
          "#9c9788"
        );
      }
    }
    box(ctx, ox, oy, 0.26, 0.26, 1.74, 1.44, 26, 29, "#d8d2c4");
    seams(
      ctx,
      ox,
      oy,
      "left",
      0.26,
      1.74,
      1.44,
      26.4,
      27.4,
      "#a8a294",
      0.05,
      0.6
    );
    seams(
      ctx,
      ox,
      oy,
      "right",
      0.26,
      1.44,
      1.74,
      26.4,
      27.4,
      "#8a8578",
      0.05,
      0.6
    );
    signboard(
      ctx,
      ox,
      oy,
      "left",
      0.8,
      1.2,
      1.44,
      27.6,
      28.8,
      "#d8d2c4",
      "#8a6f3a"
    );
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
    // A clock under the point of the roof
    roundel(
      ctx,
      ox,
      oy,
      "left",
      1.0,
      1.44,
      32,
      2.6,
      "#8a6f3a",
      "#f3f0e8",
      0,
      "#3a3d42"
    );
    extra(() => {
      // Lamps on either side of the steps, and trees in tubs
      for (const x of [0.5, 1.5]) {
        box(ctx, ox, oy, x - 0.04, 1.56, x + 0.04, 1.64, 0, 2, "#a8a294");
        const { px, py } = spot(ox, oy, x, 1.6);
        upright(ctx, px, py, (ctx) => {
          oval(ctx, px, py - 5, 2.6, 3, "#3f8a3a");
          oval(ctx, px - 0.7, py - 5.8, 1.5, 1.6, "#4f9a3f");
        });
      }
    });
    lamppost(ctx, ox, oy, 0.76, 1.56, 9);
    lamppost(ctx, ox, oy, 1.2, 1.56, 9);
    flag(ctx, ox, oy, 1.74, 1.44, 29, 9, "#2f6fb0");
    bench(ctx, ox, oy, 0.3, 1.74, true);
    bench(ctx, ox, oy, 1.58, 1.74, true);
    car(ctx, ox, oy, 1.84, 0.5, false, "#3a3d42");
    car(ctx, ox, oy, 1.84, 0.74, false, "#c8553d");
  },

  copper_mine(ctx, ox, oy) {
    ground(ctx, ox, oy, "#b89468");
    // An open pit, dug down in steps
    flat(ctx, ox, oy, 0.15, 0.15, 1.2, 1.2, "#a67c52");
    flat(ctx, ox, oy, 0.3, 0.3, 1.05, 1.05, "#8f6541");
    flat(ctx, ox, oy, 0.45, 0.45, 0.9, 0.9, "#754f33");
    flat(ctx, ox, oy, 0.58, 0.58, 0.78, 0.78, "#5c3d28");
    // The face of every step of the pit is in shadow on the far sides,
    // and a road winds down to the bottom
    for (const [from, to, color] of [
      [0.15, 1.2, "#8f6541"],
      [0.3, 1.05, "#754f33"],
      [0.45, 0.9, "#5c3d28"],
      [0.58, 0.78, "#402a1c"],
    ] as const) {
      lay(ctx, ox, oy, from, from, to, from + 0.025, color);
      lay(ctx, ox, oy, from, from, from + 0.025, to, color);
    }
    for (const [x0, y0, x1, y1] of [
      [1.05, 0.98, 1.2, 1.06],
      [0.9, 0.84, 1.05, 0.92],
      [0.78, 0.7, 0.9, 0.78],
    ]) {
      lay(ctx, ox, oy, x0, y0, x1, y1, "#b58a5c");
    }
    // Green, where the ore shows in the rock
    for (const [x, y] of [
      [0.36, 0.7],
      [0.7, 0.36],
      [0.52, 0.52],
      [0.66, 0.7],
    ]) {
      lay(ctx, ox, oy, x, y, x + 0.07, y + 0.03, "#5f9a82");
    }
    machine(ctx, ox, oy, 0.5, 0.94, "#e2a52b", "#9a5a36");
    extra(() => {
      // A digger at the bottom
      box(ctx, ox, oy, 0.6, 0.62, 0.72, 0.72, 0, 2, "#3a3d42");
      box(ctx, ox, oy, 0.61, 0.63, 0.71, 0.71, 2, 5, "#e2a52b");
      line(
        ctx,
        ox,
        oy,
        [
          [0.7, 0.7, 4.4],
          [0.78, 0.74, 8],
          [0.84, 0.78, 1],
        ],
        "#c98a1f",
        0.8
      );
    });
    box(ctx, ox, oy, 1.35, 0.3, 1.75, 0.8, 0, 16, "#8d9197", "#6f7379");
    cladding(ctx, ox, oy, 1.35, 0.3, 1.75, 0.8, 0, 16, "#8d9197");
    louvre(ctx, ox, oy, "right", 0.38, 0.72, 1.75, 9, 13);
    shutter(ctx, ox, oy, "right", 0.44, 0.66, 1.75, 0, 7, "#6f757c");
    inset(ctx, ox, oy, "left", 1.42, 1.52, 0.8, 0, 5, DOOR);
    deck(ctx, ox, oy, 1.35, 0.3, 1.75, 0.8, 16, "#6f7379");
    vent(ctx, ox, oy, 1.45, 0.4, 16, 3);
    vent(ctx, ox, oy, 1.62, 0.6, 16, 3);
    extra(() => {
      // The legs that the belt stands on
      for (const y of [0.96, 1.14, 1.32]) {
        box(ctx, ox, oy, 1.44, y, 1.46, y + 0.02, 0, 6, "#3a3d42");
        box(ctx, ox, oy, 1.58, y, 1.6, y + 0.02, 0, 6, "#3a3d42");
      }
    });
    box(ctx, ox, oy, 1.42, 0.8, 1.62, 1.35, 6, 9, "#55595f");
    extra(() => {
      // Ore on the belt, and the rollers under it
      quad(
        ctx,
        ox,
        oy,
        [
          [1.46, 0.8, 9],
          [1.58, 0.8, 9],
          [1.58, 1.35, 9],
          [1.46, 1.35, 9],
        ],
        "#8a4f30"
      );
      for (let y = 0.86; y < 1.35; y += 0.07) {
        line(
          ctx,
          ox,
          oy,
          [
            [1.62, y, 6.4],
            [1.62, y, 8.6],
          ],
          "#2f3237",
          0.3
        );
      }
    });
    mound(ctx, ox, oy, 1.5, 1.5, 0.3, 12, "#b5673c");
    mound(ctx, ox, oy, 0.6, 1.6, 0.22, 8, "#9a5a36");
    box(ctx, ox, oy, 0.95, 1.5, 1.2, 1.8, 0, 6, "#d9c9a6", "#8a6a4c");
    cladding(ctx, ox, oy, 0.95, 1.5, 1.2, 1.8, 0, 6, "#d9c9a6", "boards");
    inset(ctx, ox, oy, "right", 1.56, 1.66, 1.2, 0, 4.6, DOOR);
    inset(ctx, ox, oy, "left", 1.0, 1.14, 1.8, 2.2, 4.6, GLASS);
    barrel(ctx, ox, oy, 0.86, 1.84, "#6f757c");
    barrel(ctx, ox, oy, 0.2, 1.4, "#8a5f4c");
    lamppost(ctx, ox, oy, 1.26, 1.86, 10);
  },

  smelter(ctx, ox, oy) {
    ground(ctx, ox, oy, "#9f9c95");
    paved(ctx, ox, oy, "#9f9c95");
    for (const x of [0.4, 0.8]) {
      cylinder(ctx, ox, oy, x, 0.4, 0.1, 0, 46, "#7d6a60", "#2f2a28");
      cylinder(ctx, ox, oy, x, 0.4, 0.1, 36, 39, "#d8d2c4");
      stack(ctx, ox, oy, x, 0.4, 0.1, 46, "#7d6a60");
    }
    box(ctx, ox, oy, 0.2, 0.7, 1.4, 1.75, 0, 20, "#8a5f4c", "#6d7177");
    cladding(ctx, ox, oy, 0.2, 0.7, 1.4, 1.75, 0, 20, "#8a5f4c", "bricks");
    // Light of the furnaces inside
    windowBand(ctx, ox, oy, "left", 0.35, 0.65, 1.75, 0, 9, "#f59e0b");
    extra(() => {
      // The mouth of the furnace is brightest in the middle, and what
      // pours out of it runs into a mould
      panel(ctx, ox, oy, "left", 0.41, 0.59, 1.75, 0, 7, "#fbbf24");
      panel(ctx, ox, oy, "left", 0.46, 0.54, 1.75, 0, 5, "#fde68a");
      panel(ctx, ox, oy, "left", 0.33, 0.67, 1.75, 9, 10.2, "#3a3d42");
      panel(ctx, ox, oy, "left", 0.33, 0.35, 1.75, 0, 9, "#3a3d42");
      panel(ctx, ox, oy, "left", 0.65, 0.67, 1.75, 0, 9, "#3a3d42");
    });
    lay(ctx, ox, oy, 0.47, 1.75, 0.53, 1.92, "#f59e0b");
    windowBand(ctx, ox, oy, "left", 0.85, 1.25, 1.75, 11, 16, GLASS);
    windowBand(ctx, ox, oy, "right", 0.85, 1.6, 1.4, 11, 16, GLASS);
    shutter(ctx, ox, oy, "right", 0.9, 1.2, 1.4, 0, 8, "#6f757c");
    inset(ctx, ox, oy, "left", 0.9, 1.02, 1.75, 0, 6, DOOR);
    louvre(ctx, ox, oy, "right", 1.3, 1.6, 1.4, 3, 7);
    gableRoof(ctx, ox, oy, 0.2, 0.7, 1.4, 1.75, 20, 5, "#5d6167", "#8a5f4c");
    extra(() => {
      // A vent all along the ridge, that lets the heat out
      box(ctx, ox, oy, 0.3, 1.17, 1.3, 1.28, 24.6, 26.6, "#4a4f57", "#6d7177");
      seams(
        ctx,
        ox,
        oy,
        "left",
        0.3,
        1.3,
        1.28,
        24.6,
        26.6,
        "#2f3237",
        0.06,
        0.3
      );
    });
    cylinder(ctx, ox, oy, 1.6, 0.5, 0.2, 0, 18, "#b9bec4");
    tank(ctx, ox, oy, 1.6, 0.5, 0.2, 18, "#b9bec4");
    mound(ctx, ox, oy, 1.65, 1.5, 0.2, 8, "#b5673c");
    // Bars of copper in stacks, and a heap of slag
    pallets(ctx, ox, oy, 1.5, 1.0, 2, "#c8743c", 0.12);
    pallets(ctx, ox, oy, 1.66, 1.0, 3, "#c8743c", 0.12);
    pallets(ctx, ox, oy, 1.5, 1.16, 1, "#c8743c", 0.12);
    extra(() => {
      for (const [x, y] of [
        [0.3, 1.8],
        [0.7, 1.82],
        [0.8, 1.86],
      ]) {
        box(
          ctx,
          ox,
          oy,
          x,
          y,
          x + 0.08,
          y + 0.05,
          0,
          1.2,
          "#c8743c",
          "#e09a5c"
        );
      }
    });
    lorry(ctx, ox, oy, 1.0, 1.82, true, "#55595f", "#c8743c");
    lamppost(ctx, ox, oy, 1.88, 1.3, 10);
    fenced(ctx, ox, oy, "#6f6b64", [0.74, 1.0]);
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
    extra(() => {
      // Ripples on the pond, reeds on its far side, and a duck
      ctx.strokeStyle = ink(shade(look.water, 1.25));
      ctx.lineWidth = 0.4;
      for (const [dx, dy, wide] of [
        [-8, -2, 5],
        [4, 2, 6],
        [-2, 5, 4],
        [9, -3, 3],
      ]) {
        ctx.beginPath();
        ctx.ellipse(
          px + dx,
          py + dy,
          wide,
          wide * 0.3,
          0,
          Math.PI,
          Math.PI * 2
        );
        ctx.stroke();
      }
      ctx.strokeStyle = ink("#6f8a3f");
      ctx.lineWidth = 0.5;
      ctx.beginPath();
      for (const [dx, dy] of [
        [10, -8],
        [12, -7.4],
        [14, -6.6],
        [-14, -6],
        [-16, -5],
      ]) {
        ctx.moveTo(px + dx, py + dy);
        ctx.lineTo(px + dx + 0.6, py + dy - 5);
      }
      ctx.stroke();
      oval(ctx, px - 5, py + 1.6, 1.3, 0.8, "#f4f1ea");
      oval(ctx, px - 3.9, py + 1, 0.55, 0.5, "#f4f1ea");
    });
    drawTree(ctx, px - 22, py - 2, look.leafy.kind, look.leafy.color, 0.9);
    drawTree(ctx, px + 4, py - 11, look.leafy.kind, look.leafy.color, 0.75);
    // The pipe from the pump to the tank, and from there to the gate
    lay(ctx, ox, oy, 1.48, 0.54, 1.51, 1.3, "#7f858c");
    lay(ctx, ox, oy, 1.02, 1.7, 1.05, 1.96, "#7f858c");
    // A wind pump
    const wx = ox + (1.5 - 0.5) * HALF_W;
    const wy = oy + (1.5 + 0.5) * HALF_H;
    derrick(ctx, wx, wy, 34);
    circle(ctx, wx, wy - 35, 7, "#c9ced4");
    extra(() => {
      // The blades of the wheel, and the vane that turns it into the wind
      ctx.strokeStyle = ink("#8d9399");
      ctx.lineWidth = 0.5;
      ctx.beginPath();
      for (let blade = 0; blade < 12; blade++) {
        const angle = (blade / 12) * Math.PI * 2;
        ctx.moveTo(wx + Math.cos(angle) * 2, wy - 35 + Math.sin(angle) * 2);
        ctx.lineTo(wx + Math.cos(angle) * 6.8, wy - 35 + Math.sin(angle) * 6.8);
      }
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(wx, wy - 35, 4.6, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(wx + 7, wy - 35);
      ctx.lineTo(wx + 13, wy - 37.5);
      ctx.lineTo(wx + 13, wy - 32.5);
      ctx.closePath();
      ctx.fillStyle = ink("#c8553d");
      ctx.fill();
    });
    circle(ctx, wx, wy - 35, 1.8, "#3a3d42");
    box(ctx, ox, oy, 1.25, 1.3, 1.75, 1.72, 0, 9, "#eadfc6", "#a7adb4");
    cladding(ctx, ox, oy, 1.25, 1.3, 1.75, 1.72, 0, 9, "#eadfc6", "blocks");
    inset(ctx, ox, oy, "left", 1.34, 1.46, 1.72, 0, 6, DOOR);
    inset(ctx, ox, oy, "left", 1.54, 1.68, 1.72, 3, 6.5, GLASS);
    inset(ctx, ox, oy, "right", 1.4, 1.62, 1.75, 3, 6.5, GLASS);
    deck(ctx, ox, oy, 1.25, 1.3, 1.75, 1.72, 9, "#a7adb4");
    vent(ctx, ox, oy, 1.4, 1.42, 9);
    solar(ctx, ox, oy, 1.48, 1.44, 1.7, 1.64, 9);
    cylinder(ctx, ox, oy, 1.02, 1.55, 0.13, 0, 9, "#b9bec4", "#8fbfe0");
    hoops(ctx, ox, oy, 1.02, 1.55, 0.13, [3, 6], "#8d9399", 0.3);
    staves(ctx, ox, oy, 1.02, 1.55, 0.13, 0, 9, "#a2a8ae", 6, 0.25);
    ladder(ctx, ox, oy, 1.02, 1.68, 0, 10);
    extra(() => {
      // A tap with a trough under it, and buckets
      box(ctx, ox, oy, 0.5, 1.6, 0.76, 1.68, 0, 1.6, "#8a6642", "#74b6e6");
      for (const [x, y] of [
        [0.4, 1.74],
        [0.48, 1.78],
      ]) {
        cylinder(ctx, ox, oy, x, y, 0.025, 0, 1.8, "#8d9399", "#74b6e6");
      }
    });
    fence(ctx, ox, oy, 0.1, 1.3, 0.6, 1.3, "#8a6642", 2.2);
    fence(ctx, ox, oy, 0.1, 1.3, 0.1, 1.9, "#8a6642", 2.2);
  },

  water_tower(ctx, ox, oy) {
    ground(ctx, ox, oy, "#cdbb8c");
    for (const [x, y] of [
      [0.62, 0.62],
      [1.02, 0.62],
      [0.62, 1.02],
      [1.02, 1.02],
    ]) {
      cylinder(ctx, ox, oy, x, y, 0.035, 0, 30, "#6f757c");
    }
    cylinder(ctx, ox, oy, 0.82, 0.82, 0.07, 0, 30, "#8d9399");
    extra(() => {
      // Braces from leg to leg, on the two sides that face the map
      for (const [z0, z1] of [
        [0, 10],
        [10, 20],
        [20, 30],
      ]) {
        for (const [a, b] of [
          [
            [0.62, 1.02],
            [1.02, 1.02],
          ],
          [
            [1.02, 0.62],
            [1.02, 1.02],
          ],
        ]) {
          line(
            ctx,
            ox,
            oy,
            [
              [a[0], a[1], z0],
              [b[0], b[1], z1],
              [a[0], a[1], z1],
              [b[0], b[1], z0],
            ],
            "#55595f",
            0.4
          );
        }
      }
      // The concrete that every leg stands in
      for (const [x, y] of [
        [0.62, 1.02],
        [1.02, 1.02],
        [1.02, 0.62],
      ]) {
        box(
          ctx,
          ox,
          oy,
          x - 0.06,
          y - 0.06,
          x + 0.06,
          y + 0.06,
          0,
          1.4,
          "#b9b4a8"
        );
      }
    });
    ladder(ctx, ox, oy, 0.82, 0.89, 0, 30);
    cylinder(ctx, ox, oy, 0.82, 0.82, 0.38, 30, 46, "#dfe6ea", "#c2ccd2");
    cylinder(ctx, ox, oy, 0.82, 0.82, 0.38, 36, 39, "#5aa7d8");
    staves(ctx, ox, oy, 0.82, 0.82, 0.38, 30, 46, "#c2ccd2", 14, 0.25);
    hoops(ctx, ox, oy, 0.82, 0.82, 0.38, [31, 34.5, 41, 45], "#aab5bc", 0.4);
    // A walk around the tank, with a rail, and a rail around the top
    hoops(ctx, ox, oy, 0.82, 0.82, 0.42, [30], "#6f757c", 0.9);
    hoops(ctx, ox, oy, 0.82, 0.82, 0.42, [31, 32], "#3a3d42", 0.3);
    crownRail(ctx, ox, oy, 0.82, 0.82, 0.34, 46);
    cylinder(ctx, ox, oy, 0.82, 0.82, 0.1, 46, 49, "#a7adb4");
    aerial(ctx, ox, oy, 0.82, 0.82, 49, 5);
    // Pipes on the ground, to the pump house and to the small tank
    lay(ctx, ox, oy, 0.82, 1.1, 0.85, 1.5, "#7f858c");
    lay(ctx, ox, oy, 0.6, 1.47, 1.3, 1.5, "#7f858c");
    box(ctx, ox, oy, 1.3, 1.25, 1.75, 1.7, 0, 9, "#eadfc6", "#b98a62");
    cladding(ctx, ox, oy, 1.3, 1.25, 1.75, 1.7, 0, 9, "#eadfc6", "blocks");
    windowBand(ctx, ox, oy, "left", 1.45, 1.6, 1.7, 0, 6, DOOR);
    inset(ctx, ox, oy, "right", 1.36, 1.56, 1.75, 3, 6.5, GLASS);
    lamp(ctx, ox, oy, "left", 1.66, 1.7, 6.4);
    deck(ctx, ox, oy, 1.3, 1.25, 1.75, 1.7, 9, "#b98a62");
    vent(ctx, ox, oy, 1.46, 1.4, 9);
    cylinder(ctx, ox, oy, 0.45, 1.55, 0.16, 0, 8, "#b9bec4", "#8fbfe0");
    hoops(ctx, ox, oy, 0.45, 1.55, 0.16, [2.6, 5.2], "#8d9399", 0.3);
    staves(ctx, ox, oy, 0.45, 1.55, 0.16, 0, 8, "#a2a8ae", 7, 0.25);
    ladder(ctx, ox, oy, 0.45, 1.71, 0, 9);
    extra(() => {
      // A wheel to open the pipe with, and a hydrant
      cylinder(ctx, ox, oy, 0.84, 1.48, 0.02, 0, 3, "#c8553d");
      cylinder(ctx, ox, oy, 0.84, 1.48, 0.05, 3, 3.5, "#c8553d");
      cylinder(ctx, ox, oy, 1.1, 1.8, 0.025, 0, 2.6, "#c8553d");
    });
    fenced(ctx, ox, oy, "#8f8566", [1.76, 1.94]);
  },

  plantation(ctx, ox, oy) {
    ground(ctx, ox, oy, "#6fae4e");
    // A track between the rows, where the cart goes
    lay(ctx, ox, oy, 0.06, 0.44, 1.94, 0.5, "#84b862");
    lay(ctx, ox, oy, 0.44, 0.06, 0.5, 1.94, "#84b862");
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
    extra(() => {
      // A ladder against one of the trees, and fruit that fell
      const { px, py } = spot(ox, oy, 0.68, 1.16);
      ctx.strokeStyle = ink("#8a6642");
      ctx.lineWidth = 0.4;
      ctx.beginPath();
      for (const side of [-1, 1]) {
        ctx.moveTo(px + side + 3, py);
        ctx.lineTo(px + side, py - 10);
      }
      for (let rung = 1; rung < 6; rung++) {
        ctx.moveTo(px + 2 - rung * 0.5, py - rung * 1.7);
        ctx.lineTo(px + 4 - rung * 0.5, py - rung * 1.7);
      }
      ctx.stroke();
      for (const [x, y] of [
        [0.34, 0.4],
        [0.76, 0.36],
        [1.2, 0.8],
        [0.3, 1.24],
        [0.78, 1.64],
        [0.2, 1.6],
      ]) {
        const fruit = spot(ox, oy, x, y);
        oval(ctx, fruit.px, fruit.py, 0.7, 0.5, "#f08a2c");
      }
    });
    lay(ctx, ox, oy, 1.86, 1.4, 1.96, 1.6, "#c9b98a");
    box(ctx, ox, oy, 1.2, 1.25, 1.8, 1.75, 0, 9, "#e9d9b0");
    cladding(ctx, ox, oy, 1.2, 1.25, 1.8, 1.75, 0, 9, "#e9d9b0", "boards");
    windowBand(ctx, ox, oy, "left", 1.4, 1.6, 1.75, 0, 6, "#7a5236");
    inset(ctx, ox, oy, "left", 1.26, 1.36, 1.75, 3, 6.5, GLASS);
    inset(ctx, ox, oy, "left", 1.64, 1.74, 1.75, 3, 6.5, GLASS);
    inset(ctx, ox, oy, "right", 1.34, 1.46, 1.8, 3, 6.5, GLASS);
    inset(ctx, ox, oy, "right", 1.56, 1.68, 1.8, 3, 6.5, GLASS);
    gableRoof(ctx, ox, oy, 1.15, 1.2, 1.85, 1.8, 9, 7, "#b5533c", "#e9d9b0");
    extra(() => {
      // Crates of fruit, stacked by the door, and a cart with more
      for (const [x, y, z] of [
        [0.92, 1.72, 0],
        [1.04, 1.72, 0],
        [0.98, 1.72, 2.2],
        [0.92, 1.84, 0],
      ]) {
        box(
          ctx,
          ox,
          oy,
          x,
          y,
          x + 0.1,
          y + 0.1,
          z,
          z + 2.2,
          "#a67c52",
          "#f08a2c"
        );
      }
      box(ctx, ox, oy, 1.3, 1.84, 1.52, 1.94, 1.2, 3, "#8a6642", "#f08a2c");
      panel(ctx, ox, oy, "left", 1.33, 1.39, 1.94, 0, 1.6, "#3a3d42");
      panel(ctx, ox, oy, "left", 1.44, 1.5, 1.94, 0, 1.6, "#3a3d42");
    });
    fence(ctx, ox, oy, 0.06, 1.95, 0.86, 1.95, "#8a6642", 2.2);
    fence(ctx, ox, oy, 1.95, 0.06, 1.95, 1.2, "#8a6642", 2.2);
  },

  food_plant(ctx, ox, oy) {
    ground(ctx, ox, oy, "#aaa69d");
    paved(ctx, ox, oy, "#aaa69d");
    for (const x of [0.38, 0.72, 1.06]) {
      cylinder(ctx, ox, oy, x, 0.4, 0.15, 0, 30, "#e3e6e8", "#bfc5ca");
      // Every silo is of sheets bolted together, with a cap on top
      hoops(ctx, ox, oy, x, 0.4, 0.15, [5, 10, 15, 20, 25], "#c2c7cb", 0.3);
      staves(ctx, ox, oy, x, 0.4, 0.15, 0, 30, "#cdd2d6", 7, 0.25);
      coneCap(ctx, ox, oy, x, 0.4, 0.15, 30, 4, "#c9ced4");
    }
    extra(() => {
      // A walk from the top of one silo to the next, and a ladder up
      box(ctx, ox, oy, 0.38, 0.38, 1.06, 0.42, 34, 34.6, "#6f757c");
    });
    railing(ctx, ox, oy, [
      [0.38, 0.42, 34.6],
      [1.06, 0.42, 34.6],
    ]);
    ladder(ctx, ox, oy, 1.06, 0.55, 0, 34);
    box(ctx, ox, oy, 0.2, 0.75, 1.45, 1.8, 0, 16, "#f0ede4", "#b9bec4");
    cladding(ctx, ox, oy, 0.2, 0.75, 1.45, 1.8, 0, 16, "#f0ede4");
    box(ctx, ox, oy, 0.2, 0.75, 1.45, 1.8, 16, 18, "#3f8fbf", "#b9bec4");
    windowBand(ctx, ox, oy, "left", 0.3, 1.35, 1.8, 7, 11, GLASS);
    windowBand(ctx, ox, oy, "right", 0.85, 1.7, 1.45, 7, 11, GLASS);
    windowBand(ctx, ox, oy, "left", 0.5, 0.8, 1.8, 0, 5, "#55595f");
    shutter(ctx, ox, oy, "left", 0.5, 0.8, 1.8, 0, 5);
    shutter(ctx, ox, oy, "left", 0.9, 1.2, 1.8, 0, 5);
    inset(ctx, ox, oy, "left", 0.3, 0.4, 1.8, 0, 5, DOOR);
    signboard(
      ctx,
      ox,
      oy,
      "left",
      0.56,
      1.14,
      1.8,
      12.6,
      15,
      "#f0ede4",
      "#3f8fbf"
    );
    deck(ctx, ox, oy, 0.2, 0.75, 1.45, 1.8, 18, "#b9bec4");
    for (const x of [0.32, 0.62, 0.92]) {
      cooler(ctx, ox, oy, x, 0.9, 18, 0.16);
      skylight(ctx, ox, oy, x, 1.3, x + 0.2, 1.56, 18);
    }
    vent(ctx, ox, oy, 1.3, 1.0, 18, 2.6);
    vent(ctx, ox, oy, 1.3, 1.2, 18, 2.6);
    extra(() => {
      // The pipe that the grain comes down from the silos through
      box(ctx, ox, oy, 0.7, 0.5, 0.76, 0.8, 20, 22, "#a9b1ba");
    });
    box(ctx, ox, oy, 1.45, 1.15, 1.85, 1.8, 0, 9, "#d9d4c6", "#9da2a7");
    cladding(ctx, ox, oy, 1.45, 1.15, 1.85, 1.8, 0, 9, "#d9d4c6");
    inset(ctx, ox, oy, "right", 1.22, 1.34, 1.85, 0, 6, DOOR);
    inset(ctx, ox, oy, "right", 1.44, 1.72, 1.85, 3, 6.5, GLASS);
    inset(ctx, ox, oy, "left", 1.52, 1.78, 1.8, 3, 6.5, GLASS);
    deck(ctx, ox, oy, 1.45, 1.15, 1.85, 1.8, 9, "#9da2a7");
    cooler(ctx, ox, oy, 1.54, 1.3, 9, 0.12);
    dish(ctx, ox, oy, 1.74, 1.66, 9);
    cylinder(ctx, ox, oy, 1.6, 0.5, 0.07, 0, 36, "#b9bec4", "#4a4a4a");
    stack(ctx, ox, oy, 1.6, 0.5, 0.07, 36, "#b9bec4");
    pallets(ctx, ox, oy, 1.6, 0.86, 2, "#e9dcc3", 0.11);
    pallets(ctx, ox, oy, 1.74, 0.86, 1, "#c9a36b", 0.11);
    lorry(ctx, ox, oy, 0.52, 1.83, true, "#3f8fbf");
    lorry(ctx, ox, oy, 0.92, 1.83, true, "#4a9d5b");
    lamppost(ctx, ox, oy, 1.9, 1.0, 10);
    fenced(ctx, ox, oy, "#7f858c", [0.66, 0.84]);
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
      extra(() => {
        // The ice around every hole is wet, and a line goes down into it
        // from a rod on a stand
        ctx.strokeStyle = ink("#8fbfd8");
        ctx.lineWidth = 0.4;
        ctx.beginPath();
        ctx.ellipse(lake.px + dx, lake.py + dy, 4.4, 2.3, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = ink("#6b4a2b");
        ctx.beginPath();
        ctx.moveTo(lake.px + dx + 5, lake.py + dy + 1);
        ctx.lineTo(lake.px + dx + 0.5, lake.py + dy - 5);
        ctx.stroke();
        ctx.strokeStyle = ink("#3a3d42");
        ctx.lineWidth = 0.2;
        ctx.beginPath();
        ctx.moveTo(lake.px + dx + 0.5, lake.py + dy - 5);
        ctx.lineTo(lake.px + dx, lake.py + dy);
        ctx.stroke();
      });
    }
    extra(() => {
      // Cracks in the ice, and the tracks of a sled across the snow
      ctx.strokeStyle = ink("#e4f1f7");
      ctx.lineWidth = 0.35;
      ctx.beginPath();
      for (const [x0, y0, x1, y1, x2, y2] of [
        [-22, -3, -14, -5, -9, -2],
        [6, -8, 12, -6, 15, -8],
        [-6, 8, 2, 9, 8, 7],
      ]) {
        ctx.moveTo(lake.px + x0, lake.py + y0);
        ctx.lineTo(lake.px + x1, lake.py + y1);
        ctx.lineTo(lake.px + x2, lake.py + y2);
      }
      ctx.stroke();
    });
    for (const y of [1.36, 1.42]) {
      lay(ctx, ox, oy, 0.1, y, 1.2, y + 0.012, "#d3dde5");
    }
    // Huts out on the ice
    box(ctx, ox, oy, 0.5, 0.42, 0.72, 0.64, 0, 7, "#b9543f");
    cladding(ctx, ox, oy, 0.5, 0.42, 0.72, 0.64, 0, 7, "#b9543f", "boards");
    inset(ctx, ox, oy, "left", 0.57, 0.65, 0.64, 0, 5, DOOR);
    gableRoof(ctx, ox, oy, 0.47, 0.39, 0.75, 0.67, 7, 4, SNOW, "#b9543f");
    vent(ctx, ox, oy, 0.56, 0.5, 9.5, 3);
    box(ctx, ox, oy, 0.98, 0.84, 1.18, 1.04, 0, 7, "#3f7fa6");
    cladding(ctx, ox, oy, 0.98, 0.84, 1.18, 1.04, 0, 7, "#3f7fa6", "boards");
    inset(ctx, ox, oy, "left", 1.04, 1.12, 1.04, 0, 5, DOOR);
    inset(ctx, ox, oy, "right", 0.9, 0.98, 1.18, 3, 5.4, GLASS);
    gableRoof(ctx, ox, oy, 0.95, 0.81, 1.21, 1.07, 7, 4, SNOW, "#3f7fa6");
    vent(ctx, ox, oy, 1.04, 0.92, 9.5, 3);
    rack(ctx, ox, oy, 1.3, 1.85, 0.5, 11, (x, y) => {
      oval(ctx, x, y + 3.5, 1.1, 3, "#9fb6c4");
    });
    box(ctx, ox, oy, 1.22, 1.25, 1.8, 1.72, 0, 10, "#8a6a55");
    cladding(ctx, ox, oy, 1.22, 1.25, 1.8, 1.72, 0, 10, "#8a6a55", "boards");
    windowBand(ctx, ox, oy, "left", 1.42, 1.58, 1.72, 0, 6, DOOR);
    inset(ctx, ox, oy, "left", 1.28, 1.38, 1.72, 3.4, 6.6, GLASS);
    inset(ctx, ox, oy, "left", 1.63, 1.74, 1.72, 3.4, 6.6, GLASS);
    inset(ctx, ox, oy, "right", 1.34, 1.46, 1.8, 3.4, 6.6, GLASS);
    inset(ctx, ox, oy, "right", 1.54, 1.66, 1.8, 3.4, 6.6, GLASS);
    lamp(ctx, ox, oy, "left", 1.6, 1.72, 7.4);
    gableRoof(ctx, ox, oy, 1.18, 1.21, 1.84, 1.76, 10, 7, SNOW, "#8a6a55");
    extra(() => {
      // A stove pipe through the roof, and snow shovelled against the wall
      box(ctx, ox, oy, 1.34, 1.56, 1.39, 1.61, 12, 18, "#3a3d42");
      box(ctx, ox, oy, 1.33, 1.55, 1.4, 1.62, 18, 18.8, "#55595f");
    });
    box(ctx, ox, oy, 0.4, 1.5, 0.62, 1.72, 0, 4, "#c9a36b");
    box(ctx, ox, oy, 0.66, 1.56, 0.86, 1.76, 0, 4, "#b98f58");
    extra(() => {
      // Boards nailed across the crates, and the catch laid out on the snow
      for (const [x, y, size, color] of [
        [0.4, 1.5, 0.22, "#8a6a45"],
        [0.66, 1.56, 0.2, "#7a5a3a"],
      ] as const) {
        line(
          ctx,
          ox,
          oy,
          [
            [x, y + size, 0],
            [x + size, y + size, 4],
          ],
          color,
          0.35
        );
        line(
          ctx,
          ox,
          oy,
          [
            [x + size, y + size, 0],
            [x + size, y, 4],
          ],
          shade(color, 0.8),
          0.35
        );
        line(
          ctx,
          ox,
          oy,
          [
            [x, y + size / 2, 4],
            [x + size, y + size / 2, 4],
          ],
          color,
          0.3
        );
      }
      for (const [x, y] of [
        [0.94, 1.66],
        [1.0, 1.7],
        [1.06, 1.66],
        [1.0, 1.78],
      ]) {
        const { px, py } = spot(ox, oy, x, y);
        oval(ctx, px, py, 1.9, 0.7, "#8fa6b6");
        oval(ctx, px + 1.9, py, 0.6, 0.7, "#6f8696");
      }
      // A sled, and a barrel of salt
      box(ctx, ox, oy, 0.2, 1.3, 0.5, 1.4, 0.6, 1.4, "#8a6a45");
      box(ctx, ox, oy, 0.24, 1.31, 0.42, 1.39, 1.4, 3.2, "#c9a36b");
    });
    barrel(ctx, ox, oy, 1.14, 1.84, "#8a6642");
    barrel(ctx, ox, oy, 1.24, 1.86, "#8a6642");
  },

  cannery(ctx, ox, oy) {
    ground(ctx, ox, oy, "#d5dde3");
    // Where the snow was cleared, in front of the doors
    lay(ctx, ox, oy, 0.2, 1.8, 1.5, 1.94, "#c3ccd3");
    lay(ctx, ox, oy, 1.42, 0.7, 1.52, 1.8, "#c3ccd3");
    cylinder(ctx, ox, oy, 0.42, 0.32, 0.09, 0, 42, "#9a4f43", "#3a3d42");
    stack(ctx, ox, oy, 0.42, 0.32, 0.09, 42, "#9a4f43");
    cylinder(ctx, ox, oy, 1.62, 0.48, 0.2, 0, 18, "#c9ced4");
    tank(ctx, ox, oy, 1.62, 0.48, 0.2, 18, "#c9ced4");
    box(ctx, ox, oy, 0.2, 0.6, 1.42, 1.8, 0, 15, "#4f7f9c");
    cladding(ctx, ox, oy, 0.2, 0.6, 1.42, 1.8, 0, 15, "#4f7f9c");
    windowBand(ctx, ox, oy, "left", 0.3, 0.5, 1.8, 0, 7, "#33414c");
    shutter(ctx, ox, oy, "left", 0.3, 0.5, 1.8, 0, 7, "#9aa7b0");
    windowBand(ctx, ox, oy, "left", 0.62, 1.32, 1.8, 7, 11, GLASS);
    windowBand(ctx, ox, oy, "right", 0.75, 1.65, 1.42, 7, 11, GLASS);
    inset(ctx, ox, oy, "left", 0.66, 0.78, 1.8, 0, 6, DOOR);
    shutter(ctx, ox, oy, "right", 0.9, 1.2, 1.42, 0, 6.4, "#9aa7b0");
    signboard(
      ctx,
      ox,
      oy,
      "left",
      0.86,
      1.3,
      1.8,
      2.4,
      5.2,
      "#f4f8fb",
      "#c8553d"
    );
    lamp(ctx, ox, oy, "left", 0.58, 1.8, 7.6);
    gableRoof(ctx, ox, oy, 0.16, 0.56, 1.46, 1.84, 15, 7, SNOW, "#4f7f9c");
    extra(() => {
      // Vents along the ridge, with the snow melted off them
      for (const x of [0.4, 0.8, 1.2]) {
        box(
          ctx,
          ox,
          oy,
          x,
          1.16,
          x + 0.1,
          1.24,
          21,
          23.6,
          "#6f757c",
          "#55595f"
        );
      }
    });
    // Crates of tins, ready to go
    box(ctx, ox, oy, 1.54, 1.15, 1.8, 1.41, 0, 5, "#c9a36b");
    box(ctx, ox, oy, 1.54, 1.46, 1.8, 1.72, 0, 5, "#b98f58");
    box(ctx, ox, oy, 1.58, 1.28, 1.78, 1.56, 5, 9, "#d1ad76");
    extra(() => {
      // Boards nailed across every crate, and a label
      for (const [x0, y0, x1, y1, z0, z1, color] of [
        [1.54, 1.15, 1.8, 1.41, 0, 5, "#8a6a45"],
        [1.54, 1.46, 1.8, 1.72, 0, 5, "#7a5a3a"],
        [1.58, 1.28, 1.78, 1.56, 5, 9, "#8a6a45"],
      ] as const) {
        line(
          ctx,
          ox,
          oy,
          [
            [x0, y1, z0],
            [x1, y1, z1],
          ],
          color,
          0.35
        );
        line(
          ctx,
          ox,
          oy,
          [
            [x1, y1, z0],
            [x1, y0, z1],
          ],
          shade(color, 0.8),
          0.35
        );
        line(
          ctx,
          ox,
          oy,
          [
            [x0, (y0 + y1) / 2, z1],
            [x1, (y0 + y1) / 2, z1],
          ],
          color,
          0.3
        );
        panel(
          ctx,
          ox,
          oy,
          "left",
          x0 + 0.06,
          x0 + 0.14,
          y1,
          z0 + 1.6,
          z0 + 3.4,
          "#f4f1ea"
        );
      }
    });
    for (const [x, y] of [
      [1.6, 0.9],
      [1.7, 0.92],
      [1.8, 0.9],
      [1.66, 1.0],
    ]) {
      barrel(ctx, ox, oy, x, y, "#3f7fa6");
    }
    lorry(ctx, ox, oy, 0.86, 1.83, true, "#c8553d");
    lamppost(ctx, ox, oy, 1.9, 1.06, 10);
  },

  ice_quarry(ctx, ox, oy) {
    ground(ctx, ox, oy, "#e6edf2");
    // A frozen lake, sawn out block by block down to the water
    flat(ctx, ox, oy, 0.12, 0.12, 1.26, 1.26, "#cfe6f1");
    flat(ctx, ox, oy, 0.28, 0.28, 1.1, 1.1, "#a9d3e6");
    flat(ctx, ox, oy, 0.44, 0.44, 0.94, 0.94, "#7fb7d3");
    flat(ctx, ox, oy, 0.58, 0.58, 0.8, 0.8, "#4f86bd");
    // Where the saws went: the ice is cut into blocks, step by step
    for (const [from, to, color] of [
      [0.12, 1.26, "#b9d9e8"],
      [0.28, 1.1, "#93c3da"],
      [0.44, 0.94, "#6ea6c6"],
    ] as const) {
      joints(ctx, ox, oy, from, from, to, to, color, 0.16);
      lay(ctx, ox, oy, from, from, to, from + 0.02, shade(color, 0.9));
      lay(ctx, ox, oy, from, from, from + 0.02, to, shade(color, 0.9));
    }
    // Light on the water, and a block that floats in it
    for (const [x, y] of [
      [0.62, 0.7],
      [0.7, 0.64],
    ]) {
      lay(ctx, ox, oy, x, y, x + 0.07, y + 0.012, "#8fb8dd");
    }
    extra(() => {
      box(ctx, ox, oy, 0.66, 0.72, 0.74, 0.78, 0, 1, ICE, ICE_TOP);
      // A saw, standing in the ice, and a ladder down to the water
      line(
        ctx,
        ox,
        oy,
        [
          [0.34, 1.0, 0],
          [0.36, 0.98, 6],
        ],
        "#6b4a2b",
        0.5
      );
      line(
        ctx,
        ox,
        oy,
        [
          [0.36, 0.98, 6],
          [0.42, 0.98, 6],
        ],
        "#6b4a2b",
        0.5
      );
    });
    for (const [x, y, z] of [
      [1.4, 0.26, 0],
      [1.64, 0.26, 0],
      [1.52, 0.26, 6],
      [1.4, 0.56, 0],
      [1.64, 0.56, 0],
    ]) {
      box(ctx, ox, oy, x, y, x + 0.22, y + 0.22, z, z + 6, ICE, ICE_TOP);
      // The light in every block, and straw between them
      line(
        ctx,
        ox,
        oy,
        [
          [x + 0.03, y + 0.22, z + 4.6],
          [x + 0.12, y + 0.22, z + 1.4],
        ],
        "#f3fbfe",
        0.5
      );
      line(
        ctx,
        ox,
        oy,
        [
          [x + 0.02, y + 0.03, z + 6],
          [x + 0.1, y + 0.03, z + 6],
        ],
        "#f3fbfe",
        0.4
      );
      panel(ctx, ox, oy, "left", x, x + 0.22, y + 0.22, z, z + 0.5, "#d9c48a");
    }
    const crane = spot(ox, oy, 1.02, 1.5);
    derrick(ctx, crane.px, crane.py, 26);
    extra(() => {
      // The arm of the crane, with a block of ice on its hook
      ctx.strokeStyle = ink("#3a3d42");
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(crane.px, crane.py - 26);
      ctx.lineTo(crane.px - 16, crane.py - 20);
      ctx.stroke();
      ctx.lineWidth = 0.3;
      ctx.beginPath();
      ctx.moveTo(crane.px - 16, crane.py - 20);
      ctx.lineTo(crane.px - 16, crane.py - 12);
      ctx.stroke();
      ctx.fillStyle = ink(ICE);
      ctx.fillRect(crane.px - 18.5, crane.py - 12, 5, 4);
      ctx.fillStyle = ink(ICE_TOP);
      ctx.fillRect(crane.px - 18.5, crane.py - 12, 5, 1.2);
    });
    box(ctx, ox, oy, 1.3, 1.3, 1.78, 1.72, 0, 9, "#b9543f");
    cladding(ctx, ox, oy, 1.3, 1.3, 1.78, 1.72, 0, 9, "#b9543f", "boards");
    windowBand(ctx, ox, oy, "left", 1.46, 1.6, 1.72, 0, 6, DOOR);
    inset(ctx, ox, oy, "left", 1.34, 1.43, 1.72, 3, 6.4, GLASS);
    inset(ctx, ox, oy, "right", 1.4, 1.62, 1.78, 3, 6.4, GLASS);
    lamp(ctx, ox, oy, "left", 1.66, 1.72, 6.6);
    gableRoof(ctx, ox, oy, 1.26, 1.26, 1.82, 1.76, 9, 6, SNOW, "#b9543f");
    extra(() => {
      box(ctx, ox, oy, 1.4, 1.56, 1.45, 1.61, 11, 16.4, "#3a3d42");
      box(ctx, ox, oy, 1.39, 1.55, 1.46, 1.62, 16.4, 17.2, "#55595f");
    });
    // A sled with a block on it
    box(ctx, ox, oy, 0.34, 1.52, 0.78, 1.74, 0, 2, "#8a6a45");
    box(ctx, ox, oy, 0.44, 1.54, 0.68, 1.72, 2, 8, ICE, ICE_TOP);
    extra(() => {
      // The runners of the sled, the rope it is pulled by, and the light
      // in the block
      for (const y of [1.54, 1.72]) {
        line(
          ctx,
          ox,
          oy,
          [
            [0.3, y, 1.6],
            [0.34, y, 0],
            [0.82, y, 0],
          ],
          "#55595f",
          0.4
        );
      }
      line(
        ctx,
        ox,
        oy,
        [
          [0.78, 1.63, 1.4],
          [0.96, 1.6, 0],
        ],
        "#6b4a2b",
        0.3
      );
      line(
        ctx,
        ox,
        oy,
        [
          [0.47, 1.72, 6.6],
          [0.56, 1.72, 3.2],
        ],
        "#f3fbfe",
        0.5
      );
      for (const z of [3.4, 5.6]) {
        line(
          ctx,
          ox,
          oy,
          [
            [0.44, 1.72, z],
            [0.68, 1.72, z],
            [0.68, 1.54, z],
          ],
          "#8a6a45",
          0.3
        );
      }
    });
    // Tracks in the snow, from the lake to the gate
    for (const y of [1.84, 1.9]) {
      lay(ctx, ox, oy, 0.2, y, 1.9, y + 0.012, "#d3dde5");
    }
    lamppost(ctx, ox, oy, 1.88, 1.1, 9);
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
    // Paths trodden in the snow, from dome to dome
    lay(ctx, ox, oy, 1.3, 0.76, 1.4, 1.24, "#d6e2ea");
    lay(ctx, ox, oy, 0.76, 1.3, 1.24, 1.4, "#d6e2ea");
    lay(ctx, ox, oy, 1.8, 1.44, 1.96, 1.54, "#d6e2ea");
    dome(ctx, ox, oy, 1.56, 0.62, 0.27, 17, "#d3ebf5");
    dome(ctx, ox, oy, 0.6, 1.56, 0.27, 17, "#e9f6fb");
    extra(() => {
      // A window of clear ice in every dome, with a light behind it
      for (const [x, y, z] of [
        [0.84, 1.24, 9],
        [1.56, 0.86, 5],
        [0.6, 1.8, 5],
        [0.62, 1.1, 14],
        [1.1, 1.02, 14],
      ]) {
        const { px, py } = spot(ox, oy, x, y);
        oval(ctx, px, py - z, 2, 2.6, "#35576f");
        oval(ctx, px, py - z, 1.4, 2, "#f6d77a");
      }
    });
    // A hall of ice blocks, with a light on inside
    box(ctx, ox, oy, 1.24, 1.24, 1.8, 1.74, 0, 12, ICE, ICE_TOP);
    extra(() => {
      // The blocks that it is built of
      for (const [side, from, to, at, color] of [
        ["left", 1.24, 1.8, 1.74, "#8fc6d8"],
        ["right", 1.24, 1.74, 1.8, "#74a9bd"],
      ] as const) {
        courses(ctx, ox, oy, side, from, to, at, 0, 12, color, 3, 0.3);
        for (let row = 0; row < 4; row++) {
          const first = from + (row % 2 ? 0.14 : 0.07);
          for (let along = first; along < to - 0.02; along += 0.14) {
            panel(
              ctx,
              ox,
              oy,
              side,
              along,
              along + 0.006,
              at,
              row * 3,
              row * 3 + 3,
              color
            );
          }
        }
      }
    });
    windowBand(ctx, ox, oy, "left", 1.32, 1.5, 1.74, 0, 8, "#35576f");
    windowBand(ctx, ox, oy, "left", 1.58, 1.72, 1.74, 4, 8, "#f6d77a");
    windowBand(ctx, ox, oy, "right", 1.34, 1.64, 1.8, 4, 8, "#f6d77a");
    extra(() => {
      // Light falls out of the door, and the windows have bars of ice
      panel(ctx, ox, oy, "left", 1.36, 1.46, 1.74, 0, 6.6, "#f6d77a");
      panel(ctx, ox, oy, "left", 1.405, 1.415, 1.74, 0, 6.6, "#35576f");
      seams(ctx, ox, oy, "left", 1.58, 1.72, 1.74, 4, 8, "#c79a3a", 0.047, 0.3);
      seams(ctx, ox, oy, "right", 1.34, 1.64, 1.8, 4, 8, "#a8802e", 0.06, 0.3);
      // Its name in ice over the door, and battlements of snow
      panel(ctx, ox, oy, "left", 1.3, 1.52, 1.74, 9, 11, "#f3fbfe");
      for (const along of [1.33, 1.38, 1.43, 1.48]) {
        panel(
          ctx,
          ox,
          oy,
          "left",
          along,
          along + 0.025,
          1.74,
          9.5,
          10.5,
          "#5f9cb3"
        );
      }
      for (let along = 1.24; along < 1.78; along += 0.14) {
        box(
          ctx,
          ox,
          oy,
          along,
          1.7,
          along + 0.07,
          1.74,
          12,
          13.6,
          ICE,
          ICE_TOP
        );
        box(
          ctx,
          ox,
          oy,
          1.76,
          along,
          1.8,
          along + 0.07,
          12,
          13.6,
          ICE,
          ICE_TOP
        );
      }
      // Figures cut from ice, on either side of the path
      for (const [x, y] of [
        [1.86, 1.38],
        [1.86, 1.58],
      ]) {
        box(ctx, ox, oy, x, y, x + 0.06, y + 0.04, 0, 1.2, ICE_TOP);
        box(
          ctx,
          ox,
          oy,
          x + 0.012,
          y + 0.008,
          x + 0.048,
          y + 0.032,
          1.2,
          5,
          ICE,
          ICE_TOP
        );
        const { px, py } = spot(ox, oy, x + 0.03, y + 0.02);
        oval(ctx, px, py - 6.2, 1.3, 1.3, ICE_TOP);
      }
      // A sled, and skis stuck in the snow
      box(ctx, ox, oy, 1.0, 1.82, 1.3, 1.9, 0.6, 1.4, "#8a6a45");
      box(ctx, ox, oy, 1.04, 1.83, 1.2, 1.89, 1.4, 3, "#c8553d");
      for (const x of [0.92, 0.95]) {
        line(
          ctx,
          ox,
          oy,
          [
            [x, 1.66, 0],
            [x, 1.66, 6],
          ],
          "#c8553d",
          0.4
        );
      }
    });
    lamppost(ctx, ox, oy, 1.84, 1.3, 9);
    lamppost(ctx, ox, oy, 1.84, 1.7, 9);
  },

  sand_pit(ctx, ox, oy) {
    ground(ctx, ox, oy, "#e6cf96");
    flat(ctx, ox, oy, 0.14, 0.14, 1.24, 1.24, "#d9bd7c");
    flat(ctx, ox, oy, 0.3, 0.3, 1.08, 1.08, "#c9a965");
    flat(ctx, ox, oy, 0.46, 0.46, 0.92, 0.92, "#b89552");
    // The face of every step of the pit, in shadow on the far sides, the
    // marks that the digger left, and the way down
    for (const [from, to, color] of [
      [0.14, 1.24, "#c2a565"],
      [0.3, 1.08, "#b08f4e"],
      [0.46, 0.92, "#9a7b40"],
    ] as const) {
      lay(ctx, ox, oy, from, from, to, from + 0.025, color);
      lay(ctx, ox, oy, from, from, from + 0.025, to, color);
    }
    for (const [x0, y0, x1, y1] of [
      [1.08, 1.0, 1.24, 1.08],
      [0.92, 0.84, 1.08, 0.92],
    ]) {
      lay(ctx, ox, oy, x0, y0, x1, y1, "#e2c98a");
    }
    for (const [x, y] of [
      [0.5, 0.86],
      [0.54, 0.8],
      [0.84, 0.52],
      [0.36, 0.96],
      [0.4, 0.9],
      [0.96, 0.4],
      [1.0, 0.34],
    ]) {
      lay(ctx, ox, oy, x, y, x + 0.09, y + 0.014, "#a9884a");
    }
    // A digger down in the pit
    box(ctx, ox, oy, 0.56, 0.6, 0.8, 0.78, 0, 4, "#3a3d42");
    box(ctx, ox, oy, 0.58, 0.6, 0.78, 0.76, 4, 8, "#e2a52b");
    box(ctx, ox, oy, 0.58, 0.6, 0.68, 0.7, 8, 12, "#f0c040");
    extra(() => {
      // Its tracks, the window of its cab, and stripes on its back
      for (let x = 0.58; x < 0.8; x += 0.03) {
        panel(ctx, ox, oy, "left", x, x + 0.012, 0.78, 0.4, 3.6, "#1f2023");
      }
      panel(ctx, ox, oy, "left", 0.59, 0.67, 0.7, 8.8, 11.4, GLASS);
      panel(
        ctx,
        ox,
        oy,
        "right",
        0.61,
        0.69,
        0.68,
        8.8,
        11.4,
        shade(GLASS, 0.75)
      );
      for (const y of [0.62, 0.67, 0.72]) {
        panel(ctx, ox, oy, "right", y, y + 0.02, 0.78, 4.6, 7.4, "#3a3d42");
      }
    });
    const arm = spot(ox, oy, 0.76, 0.76);
    ctx.strokeStyle = ink("#c98a1f");
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(arm.px, arm.py - 8);
    ctx.lineTo(arm.px + 7, arm.py - 13);
    ctx.lineTo(arm.px + 11, arm.py - 2);
    ctx.stroke();
    mound(ctx, ox, oy, 1.56, 0.56, 0.3, 15, "#f0dfb4");
    extra(() => {
      // The legs that the belt stands on
      for (const x of [0.9, 1.08, 1.24]) {
        box(ctx, ox, oy, x, 1.43, x + 0.02, 1.45, 0, 5, "#3a3d42");
        box(ctx, ox, oy, x, 1.49, x + 0.02, 1.51, 0, 5, "#3a3d42");
      }
    });
    // A belt carries the sand up into a hopper
    box(ctx, ox, oy, 0.86, 1.42, 1.3, 1.52, 5, 7, "#55595f");
    extra(() => {
      // Sand on the belt, and the rollers under it
      quad(
        ctx,
        ox,
        oy,
        [
          [0.86, 1.44, 7],
          [1.3, 1.44, 7],
          [1.3, 1.5, 7],
          [0.86, 1.5, 7],
        ],
        "#e6cf96"
      );
      for (let x = 0.9; x < 1.3; x += 0.06) {
        line(
          ctx,
          ox,
          oy,
          [
            [x, 1.52, 5.3],
            [x, 1.52, 6.7],
          ],
          "#2f3237",
          0.3
        );
      }
    });
    box(ctx, ox, oy, 1.3, 1.34, 1.52, 1.6, 0, 12, "#d98a2b", "#b36f1f");
    cladding(ctx, ox, oy, 1.3, 1.34, 1.52, 1.6, 0, 12, "#d98a2b");
    band(ctx, ox, oy, 1.3, 1.34, 1.52, 1.6, 10.6, 12, "#3a3d42");
    extra(() => {
      // Where the sand comes out, into a lorry
      box(ctx, ox, oy, 1.52, 1.42, 1.6, 1.52, 5, 6.4, "#8d9399");
    });
    mound(ctx, ox, oy, 0.5, 1.58, 0.24, 9, "#ead29a");
    box(ctx, ox, oy, 1.58, 1.5, 1.84, 1.8, 0, 7, "#eadfc6", "#a7adb4");
    cladding(ctx, ox, oy, 1.58, 1.5, 1.84, 1.8, 0, 7, "#eadfc6", "blocks");
    inset(ctx, ox, oy, "left", 1.62, 1.7, 1.8, 0, 5.4, DOOR);
    inset(ctx, ox, oy, "left", 1.73, 1.81, 1.8, 2.6, 5.4, GLASS);
    inset(ctx, ox, oy, "right", 1.56, 1.74, 1.84, 2.6, 5.4, GLASS);
    deck(ctx, ox, oy, 1.58, 1.5, 1.84, 1.8, 7, "#a7adb4");
    vent(ctx, ox, oy, 1.66, 1.6, 7);
    machine(ctx, ox, oy, 1.0, 1.7, "#c8553d", "#e6cf96");
    barrel(ctx, ox, oy, 1.9, 1.56, "#3f8fbf");
    lamppost(ctx, ox, oy, 1.9, 1.1, 10);
  },

  glassworks(ctx, ox, oy) {
    ground(ctx, ox, oy, "#b9ad95");
    paved(ctx, ox, oy, "#b9ad95");
    // The furnace stands inside a tall cone of brick
    cone(ctx, ox, oy, 0.62, 0.62, 0.4, 46, "#a8644a");
    const glow = spot(ox, oy, 0.74, 0.98);
    ctx.beginPath();
    ctx.ellipse(glow.px, glow.py, 4, 7, 0, Math.PI, 0);
    ctx.closePath();
    ctx.fillStyle = ink("#f59e0b");
    ctx.fill();
    extra(() => {
      // Bands of iron hold the cone together, and its bricks are laid in
      // rings. The fire inside is white at its heart
      const { px, py } = spot(ox, oy, 0.62, 0.62);
      const rx = 0.4 * Math.SQRT2 * HALF_W;
      for (let step = 1; step < 14; step++) {
        const t = step / 14;
        const half =
          (1 - t) * (1 - t) * rx +
          2 * t * (1 - t) * 0.6 * rx +
          t * t * 0.3 * rx;
        const rise = 2 * t * (1 - t) * 0.6 * 46 + t * t * 46;
        const iron = step % 4 === 0;
        ctx.strokeStyle = ink(iron ? "#4a3a35" : "#8f523c");
        ctx.lineWidth = iron ? 0.8 : 0.3;
        ctx.beginPath();
        ctx.ellipse(px, py - rise, half, half / 2, 0, 0.12, Math.PI - 0.12);
        ctx.stroke();
      }
      ctx.strokeStyle = ink("#3a2a25");
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.ellipse(px, py - 46, rx * 0.3, rx * 0.15, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(glow.px, glow.py, 2, 4, 0, Math.PI, 0);
      ctx.closePath();
      ctx.fillStyle = ink("#fde68a");
      ctx.fill();
      ctx.strokeStyle = ink("#6b3f2e");
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.ellipse(glow.px, glow.py, 4.4, 7.4, 0, Math.PI, 0);
      ctx.stroke();
    });
    mound(ctx, ox, oy, 1.56, 0.46, 0.22, 8, "#ead29a");
    box(ctx, ox, oy, 1, 0.92, 1.8, 1.76, 0, 14, "#b9785a", "#8e9296");
    cladding(ctx, ox, oy, 1, 0.92, 1.8, 1.76, 0, 14, "#b9785a", "bricks");
    windowBand(ctx, ox, oy, "left", 1.08, 1.72, 1.76, 3, 11, "#a9d9ea");
    windowBand(ctx, ox, oy, "right", 1, 1.68, 1.8, 3, 11, "#a9d9ea");
    extra(() => {
      // The windows are of many small panes, in frames of iron
      for (const [side, from, to, at, color] of [
        ["left", 1.08, 1.72, 1.76, "#4a6d7c"],
        ["right", 1, 1.68, 1.8, "#3c5a67"],
      ] as const) {
        seams(ctx, ox, oy, side, from, to, at, 3, 11, color, 0.08, 0.35);
        courses(ctx, ox, oy, side, from, to, at, 3, 11, color, 2.67, 0.35);
        panel(ctx, ox, oy, side, from, to, at, 2.4, 3, "#e9dcc3");
        panel(ctx, ox, oy, side, from, to, at, 11, 11.6, "#e9dcc3");
      }
    });
    band(ctx, ox, oy, 1, 0.92, 1.8, 1.76, 12.8, 14, "#e9dcc3");
    deck(ctx, ox, oy, 1, 0.92, 1.8, 1.76, 14, "#8e9296");
    for (const x of [1.1, 1.36, 1.62]) {
      skylight(ctx, ox, oy, x, 1.06, x + 0.14, 1.5, 14);
    }
    vent(ctx, ox, oy, 1.16, 1.64, 14, 2.4);
    vent(ctx, ox, oy, 1.7, 1.64, 14, 2.4);
    extra(() => {
      // The flue from the hall to the cone
      box(ctx, ox, oy, 0.9, 1.0, 1.0, 1.08, 8, 10, "#6f757c");
    });
    // Panes of glass, standing in a rack
    for (const y of [1.42, 1.54, 1.66]) {
      box(ctx, ox, oy, 0.28, y, 0.76, y + 0.04, 0, 9, ICE, ICE_TOP);
      extra(() => {
        // The frame they lean in, and the light in them
        for (const x of [0.28, 0.44, 0.6, 0.76]) {
          line(
            ctx,
            ox,
            oy,
            [
              [x, y + 0.04, 0],
              [x, y + 0.04, 9.6],
            ],
            "#6b4a2b",
            0.45
          );
        }
        for (const x of [0.32, 0.48, 0.64]) {
          line(
            ctx,
            ox,
            oy,
            [
              [x, y + 0.04, 7.4],
              [x + 0.07, y + 0.04, 2.6],
            ],
            "#f3fbfe",
            0.45
          );
        }
      });
    }
    crate(ctx, ox, oy, 0.3, 1.8, 0.13);
    crate(ctx, ox, oy, 0.46, 1.8, 0.13);
    crate(ctx, ox, oy, 0.38, 1.8, 0.11, 4.2);
    pallets(ctx, ox, oy, 1.2, 1.82, 2, "#cfe6ee", 0.12);
    lorry(ctx, ox, oy, 1.42, 1.83, true, "#3f8fbf", "#cfe6ee");
    lamppost(ctx, ox, oy, 0.9, 1.9, 10);
    fenced(ctx, ox, oy, "#8a8478", [0.5, 0.8]);
  },

  rubber_plantation(ctx, ox, oy) {
    ground(ctx, ox, oy, "#5f9c46");
    // Paths worn between the rows, by the people who empty the cups
    for (const at of [0.44, 0.86, 1.28]) {
      lay(ctx, ox, oy, 0.08, at, at > 1 ? 1.0 : 1.9, at + 0.05, "#6da853");
      lay(ctx, ox, oy, at, 0.08, at + 0.05, at > 1 ? 1.0 : 1.9, "#6da853");
    }
    lay(ctx, ox, oy, 1.42, 1.78, 1.58, 1.96, "#b9a57a");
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
    extra(() => {
      // A tub under the rack, that the sheets drip into, and a mangle that
      // they are rolled flat in
      box(ctx, ox, oy, 1.2, 1.1, 1.46, 1.18, 0, 1.6, "#8a6642", "#f1ead6");
      box(ctx, ox, oy, 1.6, 1.08, 1.76, 1.18, 0, 3, "#55595f");
      box(ctx, ox, oy, 1.6, 1.1, 1.76, 1.16, 3, 4.4, "#b9bec4");
    });
    box(ctx, ox, oy, 1.22, 1.36, 1.8, 1.78, 0, 8, "#d9c9a6");
    cladding(ctx, ox, oy, 1.22, 1.36, 1.8, 1.78, 0, 8, "#d9c9a6", "boards");
    windowBand(ctx, ox, oy, "left", 1.42, 1.58, 1.78, 0, 6, DOOR);
    inset(ctx, ox, oy, "left", 1.28, 1.38, 1.78, 2.8, 5.8, GLASS);
    inset(ctx, ox, oy, "left", 1.63, 1.74, 1.78, 2.8, 5.8, GLASS);
    inset(ctx, ox, oy, "right", 1.44, 1.7, 1.8, 2.8, 5.8, GLASS);
    gableRoof(ctx, ox, oy, 1.18, 1.32, 1.84, 1.82, 8, 6, "#6f7f52", "#d9c9a6");
    // Barrels of latex, and the buckets that it is carried in
    for (const [x, y] of [
      [0.96, 1.5],
      [1.06, 1.52],
      [0.98, 1.62],
      [1.08, 1.64],
    ]) {
      barrel(ctx, ox, oy, x, y, "#e9e3d0");
    }
    extra(() => {
      for (const [x, y] of [
        [0.94, 1.8],
        [1.02, 1.84],
        [1.24, 1.9],
      ]) {
        cylinder(ctx, ox, oy, x, y, 0.025, 0, 1.8, "#8d9399", "#f1ead6");
      }
      // A cart, with a load of sheets
      box(ctx, ox, oy, 1.64, 1.86, 1.86, 1.95, 1.2, 2.2, "#8a6642");
      box(ctx, ox, oy, 1.66, 1.87, 1.84, 1.94, 2.2, 4, "#ecdcae");
      panel(ctx, ox, oy, "left", 1.67, 1.72, 1.95, 0, 1.6, "#3a3d42");
      panel(ctx, ox, oy, "left", 1.78, 1.83, 1.95, 0, 1.6, "#3a3d42");
    });
    fence(ctx, ox, oy, 0.06, 1.95, 1.36, 1.95, "#8a6642", 2.2);
    fence(ctx, ox, oy, 1.95, 0.06, 1.95, 1.3, "#8a6642", 2.2);
  },

  tyre_factory(ctx, ox, oy) {
    ground(ctx, ox, oy, "#a5a39c");
    paved(ctx, ox, oy, "#a5a39c");
    cylinder(ctx, ox, oy, 0.42, 0.36, 0.1, 0, 44, "#8d9399", "#3a3d42");
    stack(ctx, ox, oy, 0.42, 0.36, 0.1, 44, "#8d9399");
    box(ctx, ox, oy, 0.2, 0.65, 1.38, 1.8, 0, 17, "#d8d4c8", "#6f7379");
    cladding(ctx, ox, oy, 0.2, 0.65, 1.38, 1.8, 0, 17, "#d8d4c8");
    box(ctx, ox, oy, 0.2, 0.65, 1.38, 1.8, 17, 19, "#e2a52b", "#6f7379");
    windowBand(ctx, ox, oy, "left", 0.3, 0.55, 1.8, 0, 7, "#55595f");
    shutter(ctx, ox, oy, "left", 0.3, 0.55, 1.8, 0, 7);
    windowBand(ctx, ox, oy, "left", 0.68, 1.28, 1.8, 8, 12, GLASS);
    windowBand(ctx, ox, oy, "right", 0.75, 1.7, 1.38, 8, 12, GLASS);
    inset(ctx, ox, oy, "left", 0.66, 0.76, 1.8, 0, 6, DOOR);
    shutter(ctx, ox, oy, "right", 0.8, 1.1, 1.38, 0, 6.4);
    louvre(ctx, ox, oy, "right", 1.3, 1.6, 1.38, 2, 6);
    signboard(
      ctx,
      ox,
      oy,
      "left",
      0.86,
      1.28,
      1.8,
      2.4,
      5.4,
      "#2b2b2e",
      "#e2a52b"
    );
    lamp(ctx, ox, oy, "left", 0.6, 1.8, 7.6);
    // Stripes where the lorries back in
    extra(() => {
      for (let x = 0.31; x < 0.55; x += 0.06) {
        panel(ctx, ox, oy, "left", x, x + 0.03, 1.8, 7, 7.8, "#e2a52b");
      }
    });
    deck(ctx, ox, oy, 0.2, 0.65, 1.38, 1.8, 19, "#6f7379");
    for (const x of [0.3, 0.6, 0.9]) {
      cooler(ctx, ox, oy, x, 0.8, 19, 0.16);
      skylight(ctx, ox, oy, x, 1.2, x + 0.2, 1.56, 19);
    }
    vent(ctx, ox, oy, 1.24, 0.9, 19, 3);
    vent(ctx, ox, oy, 1.24, 1.1, 19, 3);
    vent(ctx, ox, oy, 1.24, 1.3, 19, 3);
    extra(() => {
      // The pipe from the boiler house to its chimney
      box(ctx, ox, oy, 0.4, 0.44, 0.46, 0.66, 14, 16, "#7b8189");
    });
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
      // The tread of every tyre, and the light on its wall
      const rings: number[] = [];
      for (let tyre = 0; tyre < count; tyre++) {
        rings.push(tyre * 3.2 + 0.9, tyre * 3.2 + 1.9);
      }
      hoops(ctx, ox, oy, x, y, 0.11, rings, "#17171a", 0.3);
      staves(ctx, ox, oy, x, y, 0.11, 0, top, "#1d1d20", 12, 0.25);
      hoops(ctx, ox, oy, x, y, 0.085, [top], "#55565c", 0.5);
    }
    lorry(ctx, ox, oy, 0.5, 1.83, true, "#e2a52b", "#2b2b2e");
    lorry(ctx, ox, oy, 0.9, 1.83, true, "#3f8fbf");
    pallets(ctx, ox, oy, 1.6, 0.98, 1, "#8a6642", 0.14);
    lamppost(ctx, ox, oy, 1.9, 1.0, 10);
    fenced(ctx, ox, oy, "#7f858c", [0.84, 1.14]);
  },

  cocoa_farm(ctx, ox, oy) {
    ground(ctx, ox, oy, "#6aa84f");
    // Paths between the trees, and the yard where the beans are dried
    for (const at of [0.46, 0.86]) {
      lay(ctx, ox, oy, at, 0.08, at + 0.05, 1.9, "#79b45c");
    }
    lay(ctx, ox, oy, 0.08, 0.5, 1.28, 0.55, "#79b45c");
    lay(ctx, ox, oy, 0.08, 1.0, 1.28, 1.05, "#79b45c");
    lay(ctx, ox, oy, 1.34, 0.16, 1.92, 1.04, "#c9b98a");
    lay(ctx, ox, oy, 1.42, 1.72, 1.56, 1.96, "#c9b98a");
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
    extra(() => {
      // The beans are raked into rows, and the tables stand on legs
      for (const [y0, y1, color] of [
        [0.24, 0.56, "#8a5634"],
        [0.64, 0.96, "#96603a"],
      ] as const) {
        for (let x = 1.46; x < 1.84; x += 0.045) {
          line(
            ctx,
            ox,
            oy,
            [
              [x, y0 + 0.02, 2.5],
              [x, y1 - 0.02, 2.5],
            ],
            color,
            0.4
          );
        }
        line(
          ctx,
          ox,
          oy,
          [
            [1.42, y0, 2.5],
            [1.42, y1, 2.5],
            [1.84, y1, 2.5],
            [1.84, y0, 2.5],
            [1.42, y0, 2.5],
          ],
          "#8f7a56",
          0.5
        );
        // A rake, left on the beans
        line(
          ctx,
          ox,
          oy,
          [
            [1.5, y1 - 0.06, 2.6],
            [1.72, y0 + 0.08, 2.6],
          ],
          "#e9dcc3",
          0.4
        );
      }
    });
    box(ctx, ox, oy, 1.2, 1.24, 1.78, 1.72, 0, 8, "#d9b98c");
    cladding(ctx, ox, oy, 1.2, 1.24, 1.78, 1.72, 0, 8, "#d9b98c", "boards");
    windowBand(ctx, ox, oy, "left", 1.4, 1.56, 1.72, 0, 6, DOOR);
    inset(ctx, ox, oy, "left", 1.26, 1.36, 1.72, 2.8, 5.8, GLASS);
    inset(ctx, ox, oy, "left", 1.61, 1.72, 1.72, 2.8, 5.8, GLASS);
    inset(ctx, ox, oy, "right", 1.32, 1.44, 1.78, 2.8, 5.8, GLASS);
    inset(ctx, ox, oy, "right", 1.52, 1.64, 1.78, 2.8, 5.8, GLASS);
    hipRoof(ctx, ox, oy, 1.13, 1.17, 1.85, 1.79, 8, 9, "#c9a85a");
    cylinder(ctx, ox, oy, 0.98, 1.62, 0.08, 0, 5, "#c9b48a");
    cylinder(ctx, ox, oy, 0.8, 1.7, 0.08, 0, 5, "#bfa878");
    extra(() => {
      // The sacks are tied at the neck, and one more lies beside them
      for (const [x, y, color] of [
        [0.98, 1.62, "#a8946a"],
        [0.8, 1.7, "#9e8a5e"],
      ] as const) {
        const { px, py } = spot(ox, oy, x, y);
        oval(ctx, px, py - 5.6, 1.6, 1, color);
        ctx.strokeStyle = ink("#6b4a2b");
        ctx.lineWidth = 0.4;
        ctx.beginPath();
        ctx.moveTo(px - 2.4, py - 3.4);
        ctx.lineTo(px + 2.4, py - 3.4);
        ctx.stroke();
      }
      box(ctx, ox, oy, 0.86, 1.82, 1.04, 1.9, 0, 2, "#c9b48a");
      // Baskets of pods, not yet split
      for (const [x, y] of [
        [0.62, 1.84],
        [0.5, 1.8],
      ]) {
        cylinder(ctx, ox, oy, x, y, 0.045, 0, 2.2, "#a67c52", "#e2b93b");
      }
      // A cart
      box(ctx, ox, oy, 1.62, 1.84, 1.86, 1.94, 1.2, 3, "#8a6642", "#6b3f24");
      panel(ctx, ox, oy, "left", 1.65, 1.71, 1.94, 0, 1.6, "#3a3d42");
      panel(ctx, ox, oy, "left", 1.77, 1.83, 1.94, 0, 1.6, "#3a3d42");
    });
    fence(ctx, ox, oy, 0.06, 1.95, 1.36, 1.95, "#8a6642", 2.2);
    fence(ctx, ox, oy, 1.95, 0.06, 1.95, 1.2, "#8a6642", 2.2);
  },

  chocolate_factory(ctx, ox, oy) {
    ground(ctx, ox, oy, "#a8a49c");
    paved(ctx, ox, oy, "#a8a49c");
    cylinder(ctx, ox, oy, 0.42, 0.36, 0.1, 0, 44, "#b9785a", "#4a3a35");
    cylinder(ctx, ox, oy, 0.42, 0.36, 0.1, 34, 37, "#f3ead9");
    stack(ctx, ox, oy, 0.42, 0.36, 0.1, 44, "#b9785a");
    cylinder(ctx, ox, oy, 1.6, 0.48, 0.22, 0, 16, "#e9dcc3", "#c9b99a");
    tank(ctx, ox, oy, 1.6, 0.48, 0.22, 16, "#e9dcc3");
    box(ctx, ox, oy, 0.2, 0.65, 1.35, 1.8, 0, 18, "#7a4a2b", "#8e9296");
    cladding(ctx, ox, oy, 0.2, 0.65, 1.35, 1.8, 0, 18, "#7a4a2b", "bricks");
    box(ctx, ox, oy, 0.2, 0.65, 1.35, 1.8, 18, 20, "#f3ead9", "#8e9296");
    for (const z of [4, 11]) {
      windowBand(ctx, ox, oy, "left", 0.3, 1.25, 1.8, z, z + 4, "#f3d9a0");
      windowBand(ctx, ox, oy, "right", 0.75, 1.7, 1.35, z, z + 4, "#f3d9a0");
      extra(() => {
        // Piers of brick between the windows, with sills and lintels of
        // stone, and a bar across every one
        for (const [side, from, to, at, dim] of [
          ["left", 0.3, 1.25, 1.8, 0.84],
          ["right", 0.75, 1.7, 1.35, 0.66],
        ] as const) {
          for (let along = from + 0.13; along < to - 0.05; along += 0.158) {
            panel(
              ctx,
              ox,
              oy,
              side,
              along,
              along + 0.03,
              at,
              z,
              z + 4,
              shade("#7a4a2b", dim)
            );
          }
          seams(
            ctx,
            ox,
            oy,
            side,
            from,
            to,
            at,
            z,
            z + 4,
            shade("#b98f4a", dim),
            0.0527,
            0.3
          );
          courses(
            ctx,
            ox,
            oy,
            side,
            from,
            to,
            at,
            z,
            z + 4,
            shade("#b98f4a", dim),
            2,
            0.3
          );
          panel(
            ctx,
            ox,
            oy,
            side,
            from,
            to,
            at,
            z - 0.6,
            z,
            shade("#f3ead9", dim)
          );
          panel(
            ctx,
            ox,
            oy,
            side,
            from,
            to,
            at,
            z + 4,
            z + 4.5,
            shade("#f3ead9", dim)
          );
        }
      });
    }
    windowBand(ctx, ox, oy, "left", 0.68, 0.9, 1.8, 0, 8, "#3f2616");
    extra(() => {
      // The doors, with a fan of glass over them and a step
      doors(ctx, ox, oy, "left", 0.7, 0.88, 1.8, 6);
      panel(ctx, ox, oy, "left", 0.7, 0.88, 1.8, 6.4, 7.6, "#f3d9a0");
      box(ctx, ox, oy, 0.66, 1.8, 0.92, 1.85, 0, 0.7, "#cdc8bc");
      box(ctx, ox, oy, 0.64, 1.8, 0.94, 1.88, 8.2, 9, "#f3ead9");
      // Its name, along the top of the wall
      for (let x = 0.5; x < 1.08; x += 0.06) {
        panel(ctx, ox, oy, "left", x, x + 0.035, 1.8, 18.4, 19.6, "#7a4a2b");
      }
    });
    lamp(ctx, ox, oy, "left", 0.62, 1.8, 8.6);
    lamp(ctx, ox, oy, "left", 0.96, 1.8, 8.6);
    deck(ctx, ox, oy, 0.2, 0.65, 1.35, 1.8, 20, "#8e9296");
    for (const x of [0.32, 0.62, 0.92]) {
      skylight(ctx, ox, oy, x, 1.14, x + 0.2, 1.56, 20);
      vent(ctx, ox, oy, x + 0.1, 0.86, 20, 3);
    }
    cooler(ctx, ox, oy, 1.14, 0.8, 20, 0.14);
    extra(() => {
      // The pipe that the chocolate goes to the vat in
      box(ctx, ox, oy, 1.35, 0.6, 1.5, 0.66, 11, 12.6, "#b9bec4");
    });
    box(ctx, ox, oy, 1.35, 1.1, 1.82, 1.8, 0, 10, "#f3ead9", "#9a9ea2");
    cladding(ctx, ox, oy, 1.35, 1.1, 1.82, 1.8, 0, 10, "#f3ead9", "blocks");
    windowBand(ctx, ox, oy, "right", 1.2, 1.7, 1.82, 3, 7, "#c8553d");
    extra(() => {
      // The red band is an awning over the shop, with stripes, and the
      // window under it is full of boxes
      for (let y = 1.2; y < 1.7; y += 0.1) {
        panel(ctx, ox, oy, "right", y, y + 0.05, 1.82, 5.4, 7, "#f3ead9");
      }
      panel(ctx, ox, oy, "right", 1.2, 1.7, 1.82, 1.4, 5.4, shade(GLASS, 0.8));
      seams(
        ctx,
        ox,
        oy,
        "right",
        1.2,
        1.7,
        1.82,
        1.4,
        5.4,
        "#e6dfd0",
        0.125,
        0.35
      );
      wares(ctx, ox, oy, "right", 1.2, 1.7, 1.82, 1.6);
    });
    inset(ctx, ox, oy, "left", 1.42, 1.52, 1.8, 0, 6, DOOR);
    inset(ctx, ox, oy, "left", 1.58, 1.76, 1.8, 2.6, 6, GLASS);
    deck(ctx, ox, oy, 1.35, 1.1, 1.82, 1.8, 10, "#9a9ea2");
    cooler(ctx, ox, oy, 1.44, 1.24, 10, 0.12);
    lorry(ctx, ox, oy, 0.3, 1.83, true, "#7a4a2b");
    pallets(ctx, ox, oy, 1.02, 1.84, 2, "#c9a36b", 0.11);
    barrel(ctx, ox, oy, 1.9, 0.9, "#7a4a2b");
    barrel(ctx, ox, oy, 1.9, 1.0, "#7a4a2b");
    lamppost(ctx, ox, oy, 1.2, 1.9, 10);
    fenced(ctx, ox, oy, "#7f858c", [0.74, 1.04]);
  },

  gem_mine(ctx, ox, oy) {
    ground(ctx, ox, oy, "#8a9a6a");
    mound(ctx, ox, oy, 0.6, 0.58, 0.46, 26, "#6f7a66");
    // The way into the hill, and the rails that come out of it
    extra(() => {
      // Rock shows through the grass of the hill, and a path goes up it
      const { px, py } = spot(ox, oy, 0.6, 0.58);
      ctx.strokeStyle = ink("#5d6857");
      ctx.lineWidth = 0.5;
      ctx.beginPath();
      for (const [x, y, w] of [
        [-12, -8, 6],
        [-4, -16, 7],
        [6, -10, 6],
        [-9, -1, 5],
        [10, -2, 5],
        [1, -21, 4],
      ]) {
        ctx.moveTo(px + x, py + y);
        ctx.lineTo(px + x + w * 0.5, py + y - 1.6);
        ctx.lineTo(px + x + w, py + y + 0.4);
      }
      ctx.stroke();
    });
    // The spoil from the mine, tipped beside the rails
    lay(ctx, ox, oy, 0.6, 1.0, 0.98, 1.84, "#7f8a70");
    box(ctx, ox, oy, 0.64, 0.9, 0.94, 1, 0, 9, "#6b4a2b", "#4a3a2c");
    windowBand(ctx, ox, oy, "left", 0.71, 0.87, 1, 0, 7, "#1f1c1a");
    extra(() => {
      // The props and the beam that hold the roof of the way in, and a
      // lamp over it
      panel(ctx, ox, oy, "left", 0.69, 0.72, 1, 0, 7.6, "#8a6642");
      panel(ctx, ox, oy, "left", 0.86, 0.89, 1, 0, 7.6, "#8a6642");
      panel(ctx, ox, oy, "left", 0.67, 0.91, 1, 7, 8.2, "#9a744a");
      courses(ctx, ox, oy, "left", 0.64, 0.69, 1, 0, 9, "#553a22", 1.5, 0.3);
      courses(ctx, ox, oy, "left", 0.89, 0.94, 1, 0, 9, "#553a22", 1.5, 0.3);
    });
    lamp(ctx, ox, oy, "left", 0.79, 1, 8.4);
    flat(ctx, ox, oy, 0.75, 1, 0.83, 1.8, "#6f6a60");
    track(ctx, ox, oy, 0.75, 1, 0.83, 1.8);
    box(ctx, ox, oy, 0.71, 1.4, 0.87, 1.6, 1, 5, "#8d9399", "#2fae77");
    extra(() => {
      // The wheels of the cart, and the bands round it
      for (const y of [1.44, 1.56]) {
        const { px, py } = spot(ox, oy, 0.87, y);
        oval(ctx, px, py - 1, 0.8, 1.1, "#2a2c30");
      }
      for (const x of [0.74, 0.84]) {
        const { px, py } = spot(ox, oy, x, 1.6);
        oval(ctx, px, py - 1, 0.8, 1.1, "#2a2c30");
      }
      line(
        ctx,
        ox,
        oy,
        [
          [0.71, 1.6, 4.2],
          [0.87, 1.6, 4.2],
          [0.87, 1.4, 4.2],
        ],
        "#5f656b",
        0.4
      );
    });
    const vein = spot(ox, oy, 1.5, 0.52);
    mound(ctx, ox, oy, 1.5, 0.52, 0.26, 7, "#7d8778");
    gem(ctx, vein.px - 6, vein.py - 1, 5, "#2fae77");
    gem(ctx, vein.px + 1, vein.py - 3, 7.5, "#27a06c");
    gem(ctx, vein.px + 8, vein.py + 1, 4, "#3cc48a");
    box(ctx, ox, oy, 1.24, 1.2, 1.8, 1.7, 0, 9, "#b08a5e");
    cladding(ctx, ox, oy, 1.24, 1.2, 1.8, 1.7, 0, 9, "#b08a5e", "boards");
    windowBand(ctx, ox, oy, "left", 1.44, 1.6, 1.7, 0, 6, DOOR);
    inset(ctx, ox, oy, "left", 1.3, 1.4, 1.7, 3, 6.4, GLASS);
    inset(ctx, ox, oy, "left", 1.64, 1.75, 1.7, 3, 6.4, GLASS);
    inset(ctx, ox, oy, "right", 1.3, 1.42, 1.8, 3, 6.4, GLASS);
    inset(ctx, ox, oy, "right", 1.5, 1.62, 1.8, 3, 6.4, GLASS);
    lamp(ctx, ox, oy, "left", 1.62, 1.7, 7);
    gableRoof(ctx, ox, oy, 1.2, 1.16, 1.84, 1.74, 9, 6, "#5f7a4a", "#b08a5e");
    extra(() => {
      box(ctx, ox, oy, 1.36, 1.5, 1.41, 1.55, 11, 16, "#3a3d42");
      box(ctx, ox, oy, 1.35, 1.49, 1.42, 1.56, 16, 16.8, "#55595f");
    });
    const heap = spot(ox, oy, 0.36, 1.6);
    mound(ctx, ox, oy, 0.36, 1.6, 0.18, 5, "#7d8778");
    gem(ctx, heap.px, heap.py, 4, "#2fae77");
    extra(() => {
      // More stones in the heap, and a table that they are sorted at
      gem(ctx, heap.px - 4, heap.py + 1.4, 2.4, "#3cc48a");
      gem(ctx, heap.px + 4.4, heap.py + 1, 2.8, "#27a06c");
      box(ctx, ox, oy, 1.0, 1.78, 1.3, 1.9, 2.4, 3, "#9a744a");
      for (const [x, y] of [
        [1.01, 1.88],
        [1.28, 1.88],
        [1.28, 1.79],
      ]) {
        line(
          ctx,
          ox,
          oy,
          [
            [x, y, 0],
            [x, y, 2.4],
          ],
          "#6b4a2b",
          0.5
        );
      }
      for (const [x, color] of [
        [1.06, "#2fae77"],
        [1.13, "#3cc48a"],
        [1.2, "#27a06c"],
      ] as const) {
        const { px, py } = spot(ox, oy, x, 1.84);
        gem(ctx, px, py - 3, 1.6, color);
      }
      // A pick and a shovel, against the wall
      line(
        ctx,
        ox,
        oy,
        [
          [1.27, 1.72, 0],
          [1.29, 1.7, 5.4],
        ],
        "#6b4a2b",
        0.4
      );
      line(
        ctx,
        ox,
        oy,
        [
          [1.26, 1.7, 5],
          [1.32, 1.7, 5.6],
        ],
        "#55595f",
        0.5
      );
    });
    crate(ctx, ox, oy, 1.02, 1.54, 0.12);
    barrel(ctx, ox, oy, 1.1, 1.36, "#55595f");
    fence(ctx, ox, oy, 1.95, 0.9, 1.95, 1.95, "#8a6642", 2.2);
    fence(ctx, ox, oy, 1.0, 1.95, 1.95, 1.95, "#8a6642", 2.2);
  },

  jeweller(ctx, ox, oy) {
    ground(ctx, ox, oy, "#b9b5ab");
    paved(ctx, ox, oy, "#b9b5ab");
    flat(ctx, ox, oy, 0.2, 1.5, 1.8, 1.9, "#cdc8bc");
    joints(ctx, ox, oy, 0.2, 1.5, 1.8, 1.9, "#bdb8ab", 0.1);
    // A carpet from the kerb to the doors
    lay(ctx, ox, oy, 0.94, 1.46, 1.06, 1.9, "#1f6b4d");
    lay(ctx, ox, oy, 0.94, 1.46, 0.955, 1.9, "#d9b44a");
    lay(ctx, ox, oy, 1.045, 1.46, 1.06, 1.9, "#d9b44a");
    box(ctx, ox, oy, 0.3, 0.3, 1.7, 1.45, 0, 20, "#f1ebe0");
    ashlar(ctx, ox, oy, 0.3, 0.3, 1.7, 1.45, 0, 20, "#f1ebe0");
    // Shop windows under an awning
    windowBand(ctx, ox, oy, "left", 0.4, 0.82, 1.45, 2, 9, "#bfe3ee");
    windowBand(ctx, ox, oy, "left", 0.92, 1.08, 1.45, 0, 9, "#3a4a3f");
    windowBand(ctx, ox, oy, "left", 1.18, 1.6, 1.45, 2, 9, "#bfe3ee");
    windowBand(ctx, ox, oy, "right", 0.45, 1.3, 1.7, 2, 9, "#bfe3ee");
    extra(() => {
      // Every window has a frame of brass, a cloth of velvet at its foot,
      // and jewels laid out on it
      for (const [side, from, to, at, dim] of [
        ["left", 0.4, 0.82, 1.45, 1],
        ["left", 1.18, 1.6, 1.45, 1],
        ["right", 0.45, 1.3, 1.7, 0.8],
      ] as const) {
        panel(ctx, ox, oy, side, from, to, at, 2, 3.4, shade("#2a3a4a", dim));
        wares(ctx, ox, oy, side, from, to, at, 3.4);
        seams(
          ctx,
          ox,
          oy,
          side,
          from,
          to,
          at,
          2,
          9,
          shade("#c9a23a", dim),
          0.14,
          0.4
        );
        panel(ctx, ox, oy, side, from, to, at, 8.6, 9, shade("#c9a23a", dim));
        panel(ctx, ox, oy, side, from, to, at, 1.4, 2, shade("#d8d2c4", dim));
        // Lights over the jewels
        for (let along = from + 0.07; along < to; along += 0.14) {
          panel(
            ctx,
            ox,
            oy,
            side,
            along - 0.012,
            along + 0.012,
            at,
            7.8,
            8.4,
            "#fff3c4"
          );
        }
      }
      doors(ctx, ox, oy, "left", 0.94, 1.06, 1.45, 7.4);
      panel(ctx, ox, oy, "left", 0.94, 1.06, 1.45, 7.8, 8.8, "#bfe3ee");
      panel(ctx, ox, oy, "left", 0.995, 1.005, 1.45, 2.6, 4.4, "#d9b44a");
      // Columns on either side of the doors
      for (const x of [0.86, 1.1]) {
        box(ctx, ox, oy, x, 1.45, x + 0.04, 1.49, 0, 10, "#e4ddd0");
      }
    });
    box(ctx, ox, oy, 0.34, 1.45, 1.66, 1.56, 10, 12, "#1f6b4d", "#2a8a63");
    signboard(
      ctx,
      ox,
      oy,
      "left",
      0.76,
      1.24,
      1.56,
      10.2,
      11.8,
      "#1f6b4d",
      "#d9b44a"
    );
    extra(() => {
      // The awning is edged with gold
      panel(ctx, ox, oy, "left", 0.34, 1.66, 1.56, 10, 10.3, "#d9b44a");
      panel(ctx, ox, oy, "right", 1.45, 1.56, 1.66, 10, 10.3, "#b8962f");
    });
    for (const from of [0.45, 0.88, 1.31]) {
      windowBand(ctx, ox, oy, "left", from, from + 0.24, 1.45, 14, 18, GLASS);
      extra(() => {
        panel(
          ctx,
          ox,
          oy,
          "left",
          from - 0.02,
          from + 0.26,
          1.45,
          18,
          18.7,
          "#d8d2c4"
        );
        panel(
          ctx,
          ox,
          oy,
          "left",
          from - 0.02,
          from + 0.26,
          1.45,
          13.3,
          14,
          "#d8d2c4"
        );
      });
    }
    windowBand(ctx, ox, oy, "right", 0.45, 0.8, 1.7, 14, 18, GLASS);
    windowBand(ctx, ox, oy, "right", 0.95, 1.3, 1.7, 14, 18, GLASS);
    extra(() => {
      for (const from of [0.45, 0.95]) {
        panel(
          ctx,
          ox,
          oy,
          "right",
          from - 0.02,
          from + 0.37,
          1.7,
          18,
          18.7,
          "#aaa59a"
        );
        panel(
          ctx,
          ox,
          oy,
          "right",
          from - 0.02,
          from + 0.37,
          1.7,
          13.3,
          14,
          "#aaa59a"
        );
      }
    });
    box(ctx, ox, oy, 0.26, 0.26, 1.74, 1.49, 20, 22, "#d8d2c4");
    extra(() => {
      // Teeth under the cornice
      for (let along = 0.3; along < 1.7; along += 0.07) {
        panel(
          ctx,
          ox,
          oy,
          "left",
          along,
          along + 0.035,
          1.49,
          20,
          20.8,
          "#b3ad9f"
        );
      }
      for (let along = 0.3; along < 1.45; along += 0.07) {
        panel(
          ctx,
          ox,
          oy,
          "right",
          along,
          along + 0.035,
          1.74,
          20,
          20.8,
          "#8f8a7f"
        );
      }
    });
    deck(ctx, ox, oy, 0.26, 0.26, 1.74, 1.49, 22, "#bdb8ab");
    skylight(ctx, ox, oy, 0.42, 0.6, 0.72, 1.2, 22);
    skylight(ctx, ox, oy, 1.28, 0.6, 1.58, 1.2, 22);
    cooler(ctx, ox, oy, 0.5, 0.4, 22, 0.12);
    // An emerald the size of a car, up on the roof
    box(ctx, ox, oy, 0.9, 0.78, 1.1, 0.98, 22, 25, "#8d9399");
    const sign = spot(ox, oy, 1, 0.88);
    gem(ctx, sign.px, sign.py - 25, 11, "#2fae77");
    extra(() => {
      // Light in the facets of the emerald
      ctx.strokeStyle = ink("#8fe6c0");
      ctx.lineWidth = 0.4;
      ctx.beginPath();
      ctx.moveTo(sign.px - 6.8, sign.py - 38.75);
      ctx.lineTo(sign.px + 6.8, sign.py - 38.75);
      ctx.moveTo(sign.px - 3.7, sign.py - 43.7);
      ctx.lineTo(sign.px - 2.2, sign.py - 38.75);
      ctx.lineTo(sign.px, sign.py - 25);
      ctx.moveTo(sign.px + 3.7, sign.py - 43.7);
      ctx.lineTo(sign.px + 2.2, sign.py - 38.75);
      ctx.lineTo(sign.px, sign.py - 25);
      ctx.stroke();
    });
    // Trees in tubs, lamps and a bench on the pavement
    for (const x of [0.36, 1.64]) {
      extra(() => {
        box(ctx, ox, oy, x - 0.04, 1.6, x + 0.04, 1.68, 0, 2, "#3a4a3f");
      });
      shrub(ctx, ox, oy, x, 1.64, 0.9);
    }
    lamppost(ctx, ox, oy, 0.6, 1.86, 9);
    lamppost(ctx, ox, oy, 1.4, 1.86, 9);
    bench(ctx, ox, oy, 0.72, 1.74);
    bench(ctx, ox, oy, 1.2, 1.74);
    car(ctx, ox, oy, 1.84, 0.7, false, "#1f1f23");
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
