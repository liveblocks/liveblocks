import { createRng, type Rng } from "../rng";
import type { Ctx } from "./shapes";
import type { CanvasFactory } from "./sprites";
import type { Viewport } from "./renderer";

// What a theme with sunlight adds to the map, other than shadows: water
// that moves and glitters, grain on the ground, a glow around what is
// bright, and the color of the light.
//
// None of it reads the pixels of the map, which is slow. It is all done by
// painting over it: small pictures, most of which repeat, in the blend
// modes that a canvas has, and copies of the map that are made smaller and
// bigger again to blur them.

// The part of the map that is on screen, in world pixels
export type Bounds = {
  left: number;
  right: number;
  top: number;
  bottom: number;
};

// A small picture that repeats in all directions. What is drawn near one of
// its edges is drawn again at the other, so that it has no seams.
type Tile = { canvas: HTMLCanvasElement; width: number; height: number };

function makeTile(
  createCanvas: CanvasFactory,
  width: number,
  height: number,
  draw: (ctx: Ctx, wrapped: (paint: () => void) => void) => void
): Tile {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  if (ctx) {
    draw(ctx, (paint) => {
      for (const dx of [-width, 0, width]) {
        for (const dy of [-height, 0, height]) {
          ctx.save();
          ctx.translate(dx, dy);
          paint();
          ctx.restore();
        }
      }
    });
  }
  return { canvas, width, height };
}

// Ripples: short strokes of light, a little curved, as wide as the map's
// view of the ground makes them
function ripples(createCanvas: CanvasFactory, rng: Rng) {
  return makeTile(createCanvas, 256, 128, (ctx, wrapped) => {
    ctx.lineCap = "round";
    for (let index = 0; index < 90; index++) {
      const x = rng() * 256;
      const y = rng() * 128;
      const length = 10 + rng() * 34;
      const bend = (rng() - 0.5) * 5;
      const dark = index % 4 === 0;
      ctx.lineWidth = 0.7 + rng() * (dark ? 2.2 : 1.1);
      ctx.strokeStyle = dark
        ? `rgba(6, 30, 76, ${(0.1 + rng() * 0.12).toFixed(2)})`
        : `rgba(214, 240, 255, ${(0.1 + rng() * 0.26).toFixed(2)})`;
      wrapped(() => {
        ctx.beginPath();
        ctx.moveTo(x - length / 2, y);
        ctx.quadraticCurveTo(x, y + bend, x + length / 2, y + bend * 0.2);
        ctx.stroke();
      });
    }
  });
}

// Grain: specks that are a little lighter or darker than the ground, and a
// few bigger patches
function makeGrain(createCanvas: CanvasFactory, rng: Rng) {
  return makeTile(createCanvas, 192, 96, (ctx, wrapped) => {
    for (let index = 0; index < 60; index++) {
      const x = rng() * 192;
      const y = rng() * 96;
      const radius = 6 + rng() * 14;
      const light = rng() < 0.5;
      const glow = ctx.createRadialGradient(x, y, 0, x, y, radius);
      const color = light ? "255, 246, 190" : "10, 40, 20";
      glow.addColorStop(0, `rgba(${color}, ${light ? 0.07 : 0.08})`);
      glow.addColorStop(1, `rgba(${color}, 0)`);
      ctx.fillStyle = glow;
      wrapped(() => {
        ctx.save();
        // Patches lie flat on the ground, which is seen from above at an
        // angle
        ctx.translate(x, y);
        ctx.scale(1, 0.5);
        ctx.translate(-x, -y);
        ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
        ctx.restore();
      });
    }
    for (let index = 0; index < 1100; index++) {
      const x = rng() * 192;
      const y = rng() * 96;
      const light = rng() < 0.45;
      ctx.fillStyle = light
        ? `rgba(255, 250, 200, ${(0.04 + rng() * 0.08).toFixed(2)})`
        : `rgba(0, 30, 10, ${(0.04 + rng() * 0.09).toFixed(2)})`;
      ctx.fillRect(x, y, 0.6 + rng() * 1.4, 0.5 + rng() * 0.5);
    }
  });
}

// There is one picture of the grain: it is on the ground of the map, and on
// the ground that a sprite has of its own
let grainTile: Tile | null = null;

function grain(createCanvas: CanvasFactory) {
  return (grainTile ??= makeGrain(createCanvas, createRng(20_261)));
}

export function grainPicture(createCanvas: CanvasFactory) {
  return grain(createCanvas).canvas;
}

// Glitter: points on the water where the sun is reflected, each a small
// star. The water is divided into cells, and each cell has one point, which
// lights up for a moment on a beat of its own and somewhere else in its
// cell every time. No two points come and go together, so there is about as
// much glitter at any moment as at any other.
const GLITTER_CELL = [27, 19];
// How many seconds a point takes to light up and fade again, and how many
// seconds there are between two times that it does, at least and at most
const GLITTER_LIT = 1.7;
const GLITTER_EVERY = [3.5, 7];
// How far the points drift in a second, with the water
const GLITTER_DRIFT = [3, 1.2];
// From far away there are fewer points to a cell: below this many pixels of
// the screen to one of the map, as many fewer as there is less screen
const GLITTER_ALL = 0.9;
// The picture of one point is this many pixels wide and tall
const STAR = 64;

// One point of glitter: a soft spot of light, and on it a star with four
// rays
function star(createCanvas: CanvasFactory) {
  const canvas = createCanvas(STAR, STAR);
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const middle = STAR / 2;
    const size = middle / 1.7;
    ctx.fillStyle = "rgba(255, 244, 214, 0.34)";
    ctx.beginPath();
    ctx.ellipse(middle, middle, size * 1.5, size * 0.75, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgba(255, 252, 240, 0.95)";
    for (const [along, across] of [
      [1.6, 0.3],
      [0.3, 0.8],
    ]) {
      ctx.beginPath();
      ctx.moveTo(middle - size * along, middle);
      ctx.lineTo(middle, middle - size * across);
      ctx.lineTo(middle + size * along, middle);
      ctx.lineTo(middle, middle + size * across);
      ctx.closePath();
      ctx.fill();
    }
  }
  return canvas;
}

// A number from 0 to 1 that looks random, and is the same every time for
// the same three whole numbers
function scatter(a: number, b: number, c: number) {
  let mixed =
    Math.imul(a, 374761393) ^ Math.imul(b, 668265263) ^ Math.imul(c, 362437);
  mixed = Math.imul(mixed ^ (mixed >>> 13), 1274126177);
  mixed = Math.imul(mixed ^ (mixed >>> 15), 2246822519);
  return ((mixed ^ (mixed >>> 16)) >>> 0) / 4294967296;
}

// What is painted over water along its shores: one for each of a few lines
// that get narrower, and the foam
const SHALLOWS = "rgba(110, 226, 214, 0.07)";
const SURF = "rgba(244, 252, 255, 0.6)";
// How many times smaller than the screen the blurred copy of the map is
// that makes the glow, and how many times smaller than that the one for a
// wider glow
const GLOW_NEAR = 4;
const GLOW_FAR = 4;
const GLOW = 0.5;

export class Effects {
  private readonly createCanvas: CanvasFactory;
  private readonly star: HTMLCanvasElement;
  private readonly tiles: {
    ripples: Tile;
    grain: Tile;
  };
  // Patterns belong to the canvas that they were made for
  private readonly patterns = new WeakMap<Ctx, Map<Tile, CanvasPattern>>();
  // Copies of the map for the glow, of the main view and of a second view
  private readonly copies: HTMLCanvasElement[][] = [[], []];

  constructor(createCanvas: CanvasFactory) {
    this.createCanvas = createCanvas;
    this.star = star(createCanvas);
    const rng = createRng(20_260);
    this.tiles = {
      ripples: ripples(createCanvas, rng),
      grain: grain(createCanvas),
    };
  }

  // Covers what is on screen with a picture that repeats, `scale` times its
  // size and moved by (dx, dy) world pixels
  private cover(
    ctx: Ctx,
    bounds: Bounds,
    tile: Tile,
    scale: number,
    dx: number,
    dy: number
  ) {
    let patterns = this.patterns.get(ctx);
    if (!patterns) {
      patterns = new Map();
      this.patterns.set(ctx, patterns);
    }
    let pattern = patterns.get(tile);
    if (!pattern) {
      const made = ctx.createPattern(tile.canvas, "repeat");
      if (!made) {
        return;
      }
      pattern = made;
      patterns.set(tile, pattern);
    }
    // Moving it by a whole picture changes nothing, and keeps numbers small
    const moveX = dx % (tile.width * scale);
    const moveY = dy % (tile.height * scale);
    ctx.save();
    ctx.translate(moveX, moveY);
    ctx.scale(scale, scale);
    ctx.fillStyle = pattern;
    ctx.fillRect(
      (bounds.left - moveX) / scale,
      (bounds.top - moveY) / scale,
      (bounds.right - bounds.left) / scale,
      (bounds.bottom - bounds.top) / scale
    );
    ctx.restore();
  }

  // Ripples that cross each other, and glitter. The caller clips to where
  // the water is.
  water(ctx: Ctx, bounds: Bounds, seconds: number) {
    const { ripples } = this.tiles;
    ctx.save();
    ctx.globalCompositeOperation = "soft-light";
    ctx.globalAlpha = 1;
    this.cover(ctx, bounds, ripples, 1, seconds * 6, seconds * 2.4);
    this.cover(ctx, bounds, ripples, 1.7, -seconds * 4.5, seconds * 3.1);
    ctx.globalCompositeOperation = "lighter";
    this.glitter(ctx, bounds, seconds);
    ctx.restore();
  }

  private glitter(ctx: Ctx, bounds: Bounds, seconds: number) {
    const [cellWidth, cellHeight] = GLITTER_CELL;
    const [soonest, latest] = GLITTER_EVERY;
    const driftX = seconds * GLITTER_DRIFT[0];
    const driftY = seconds * GLITTER_DRIFT[1];
    // How many pixels of the screen one pixel of the map is
    const pixels = Math.abs(ctx.getTransform().a) || 1;
    const share = Math.min(1, (pixels / GLITTER_ALL) ** 2);
    // A point is never smaller than about a pixel of the screen
    const smallest = 0.5 / pixels;

    const firstX = Math.floor((bounds.left - driftX) / cellWidth) - 1;
    const lastX = Math.floor((bounds.right - driftX) / cellWidth) + 1;
    const firstY = Math.floor((bounds.top - driftY) / cellHeight) - 1;
    const lastY = Math.floor((bounds.bottom - driftY) / cellHeight) + 1;
    for (let cellY = firstY; cellY <= lastY; cellY++) {
      for (let cellX = firstX; cellX <= lastX; cellX++) {
        if (share < 1 && scatter(cellX, cellY, 1) > share) {
          continue;
        }
        const every = soonest + scatter(cellX, cellY, 2) * (latest - soonest);
        const beat = seconds / every + scatter(cellX, cellY, 3);
        const lit = ((beat % 1) * every) / GLITTER_LIT;
        if (lit >= 1) {
          continue;
        }
        const light = Math.sin(Math.PI * lit) ** 2;
        if (light < 0.04) {
          continue;
        }
        const turn = 4 * Math.floor(beat);
        const x = (cellX + scatter(cellX, cellY, turn + 4)) * cellWidth;
        const y = (cellY + scatter(cellX, cellY, turn + 5)) * cellHeight;
        const size =
          1.7 *
          Math.max(smallest, 0.7 + scatter(cellX, cellY, turn + 6) ** 2 * 2.6);
        ctx.globalAlpha = light;
        ctx.drawImage(
          this.star,
          x + driftX - size,
          y + driftY - size,
          size * 2,
          size * 2
        );
      }
    }
  }

  // Shallow water along the shores. Their lines are on the grid of tiles,
  // and so is the canvas. Half of each line is on the land: the caller clips
  // to where the water is.
  shallows(ctx: Ctx, shores: Path2D) {
    ctx.save();
    ctx.lineCap = "round";
    ctx.strokeStyle = SHALLOWS;
    for (const width of [1.7, 1.4, 1.1, 0.8, 0.5, 0.25]) {
      ctx.lineWidth = width;
      ctx.stroke(shores);
    }
    ctx.restore();
  }

  // Foam on the beach, that comes in and goes out. On the grid of tiles as
  // well.
  surf(ctx: Ctx, shores: Path2D, seconds: number) {
    ctx.save();
    ctx.lineCap = "round";
    ctx.strokeStyle = SURF;
    ctx.lineWidth = 0.13 + 0.07 * Math.sin(seconds * 1.3);
    ctx.stroke(shores);
    ctx.restore();
  }

  ground(ctx: Ctx, bounds: Bounds) {
    this.cover(ctx, bounds, this.tiles.grain, 1, 0, 0);
  }

  private copy(index: number, level: number, width: number, height: number) {
    const copy = (this.copies[index][level] ??= this.createCanvas(1, 1));
    if (copy.width !== width || copy.height !== height) {
      copy.width = width;
      copy.height = height;
    }
    return copy;
  }

  // The finishing touches, on the whole picture: a glow around what is
  // bright, light that is warm on the side of the sun and cool away from
  // it, and darker corners
  finish(ctx: Ctx, viewport: Viewport, secondary: boolean) {
    const index = secondary ? 1 : 0;
    const width = Math.ceil(viewport.width * viewport.dpr);
    const height = Math.ceil(viewport.height * viewport.dpr);
    if (width < 1 || height < 1) {
      return;
    }
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;

    // The map is copied, small. Multiplied by itself, twice, only what is
    // bright is left of it. Blown up again, that is a blur of all that is
    // bright, which is added to the map.
    const nearWidth = Math.ceil(width / GLOW_NEAR);
    const nearHeight = Math.ceil(height / GLOW_NEAR);
    const near = this.copy(index, 0, nearWidth, nearHeight);
    const squared = this.copy(index, 1, nearWidth, nearHeight);
    const nearCtx = near.getContext("2d");
    const squaredCtx = squared.getContext("2d");
    if (nearCtx && squaredCtx) {
      squaredCtx.globalCompositeOperation = "copy";
      squaredCtx.drawImage(
        ctx.canvas,
        0,
        0,
        width,
        height,
        0,
        0,
        nearWidth,
        nearHeight
      );
      nearCtx.globalCompositeOperation = "copy";
      nearCtx.drawImage(squared, 0, 0);
      nearCtx.globalCompositeOperation = "multiply";
      nearCtx.drawImage(squared, 0, 0);
      nearCtx.drawImage(squared, 0, 0);
      // A wider glow is the same picture, smaller still. It is made in a
      // corner of the first copy, which isn't needed anymore: a canvas of
      // its own would be so small that browsers keep it off the graphics
      // card, and would wait for the picture to come from there.
      const farWidth = Math.ceil(nearWidth / GLOW_FAR);
      const farHeight = Math.ceil(nearHeight / GLOW_FAR);
      squaredCtx.drawImage(near, 0, 0, farWidth, farHeight);
      nearCtx.globalCompositeOperation = "source-over";
      nearCtx.globalAlpha = 0.6;
      nearCtx.drawImage(
        squared,
        0,
        0,
        farWidth,
        farHeight,
        0,
        0,
        nearWidth,
        nearHeight
      );
      nearCtx.globalAlpha = 1;

      ctx.globalCompositeOperation = "screen";
      ctx.globalAlpha = GLOW;
      ctx.drawImage(near, 0, 0, width, height);
      ctx.globalAlpha = 1;
    }

    // The sun is low on the left
    const light = ctx.createLinearGradient(0, 0, width, height * 0.8);
    light.addColorStop(0, "rgba(255, 190, 110, 0.4)");
    light.addColorStop(0.45, "rgba(255, 214, 160, 0.1)");
    light.addColorStop(1, "rgba(52, 70, 150, 0.3)");
    ctx.globalCompositeOperation = "soft-light";
    ctx.fillStyle = light;
    ctx.fillRect(0, 0, width, height);

    const reach = Math.hypot(width, height) / 2;
    const corners = ctx.createRadialGradient(
      width / 2,
      height / 2,
      reach * 0.55,
      width / 2,
      height / 2,
      reach
    );
    corners.addColorStop(0, "rgba(10, 12, 40, 0)");
    corners.addColorStop(1, "rgba(10, 12, 40, 0.38)");
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = corners;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }
}
