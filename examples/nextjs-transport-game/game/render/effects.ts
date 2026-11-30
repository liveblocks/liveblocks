import { createRng, type Rng } from "../rng";
import type { Ctx } from "./shapes";
import type { CanvasFactory } from "./sprites";
import type { Viewport } from "./renderer";

// What a theme with sunlight adds to the map, other than shadows: water
// that moves and glitters, grain on the ground, the shadows of clouds that
// drift over, a glow around what is bright, and the color of the light.
//
// None of it reads the pixels of the map, which is slow. It is all done by
// painting over it: small pictures that repeat, in the blend modes that a
// canvas has, and copies of the map that are made smaller and bigger again
// to blur them.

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

// Glitter: a few points where the sun is reflected, each a small star. The
// picture is big, as it shows when the same stars come back too soon.
function glitter(createCanvas: CanvasFactory, rng: Rng) {
  return makeTile(createCanvas, 640, 384, (ctx, wrapped) => {
    for (let index = 0; index < 150; index++) {
      const x = rng() * 640;
      const y = rng() * 384;
      const size = 0.7 + rng() ** 2 * 3.2;
      wrapped(() => {
        ctx.fillStyle = "rgba(255, 244, 214, 0.34)";
        ctx.beginPath();
        ctx.ellipse(x, y, size * 1.5, size * 0.75, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "rgba(255, 252, 240, 0.95)";
        ctx.beginPath();
        ctx.moveTo(x - size * 1.6, y);
        ctx.lineTo(x, y - size * 0.3);
        ctx.lineTo(x + size * 1.6, y);
        ctx.lineTo(x, y + size * 0.3);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(x - size * 0.3, y);
        ctx.lineTo(x, y - size * 0.8);
        ctx.lineTo(x + size * 0.3, y);
        ctx.lineTo(x, y + size * 0.8);
        ctx.closePath();
        ctx.fill();
      });
    }
  });
}

// Grain: specks that are a little lighter or darker than the ground, and a
// few bigger patches
function grain(createCanvas: CanvasFactory, rng: Rng) {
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

// Clouds, as the shadows that they cast: white where the sun shines, and
// the blue of a shadow under each of them
function clouds(createCanvas: CanvasFactory, rng: Rng) {
  return makeTile(createCanvas, 512, 256, (ctx, wrapped) => {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, 512, 256);
    for (let cloud = 0; cloud < 7; cloud++) {
      const x = rng() * 512;
      const y = rng() * 256;
      const puffs = 5 + Math.floor(rng() * 5);
      for (let puff = 0; puff < puffs; puff++) {
        const px = x + (rng() - 0.5) * 120;
        const py = y + (rng() - 0.5) * 44;
        const radius = 26 + rng() * 44;
        const shadow = ctx.createRadialGradient(px, py, 0, px, py, radius);
        shadow.addColorStop(0, "rgba(64, 78, 140, 0.4)");
        shadow.addColorStop(0.55, "rgba(64, 78, 140, 0.22)");
        shadow.addColorStop(1, "rgba(64, 78, 140, 0)");
        ctx.fillStyle = shadow;
        wrapped(() => {
          ctx.save();
          ctx.translate(px, py);
          ctx.scale(1, 0.5);
          ctx.translate(-px, -py);
          ctx.fillRect(px - radius, py - radius, radius * 2, radius * 2);
          ctx.restore();
        });
      }
    }
  });
}

// What is painted over water along its shores: one for each of a few lines
// that get narrower, and the foam
const SHALLOWS = "rgba(110, 226, 214, 0.07)";
const SURF = "rgba(244, 252, 255, 0.6)";
// How much bigger than its picture the shadow of the clouds is
const CLOUD_SCALE = 6;
// How many times smaller than the screen the blurred copy of the map is
// that makes the glow, and how many times smaller than that the one for a
// wider glow
const GLOW_NEAR = 4;
const GLOW_FAR = 4;
const GLOW = 0.5;

export class Effects {
  private readonly createCanvas: CanvasFactory;
  private readonly tiles: {
    ripples: Tile;
    glitter: Tile[];
    grain: Tile;
    clouds: Tile;
  };
  // Patterns belong to the canvas that they were made for
  private readonly patterns = new WeakMap<Ctx, Map<Tile, CanvasPattern>>();
  // Copies of the map for the glow, of the main view and of a second view
  private readonly copies: HTMLCanvasElement[][] = [[], []];

  constructor(createCanvas: CanvasFactory) {
    this.createCanvas = createCanvas;
    const rng = createRng(20_260);
    this.tiles = {
      ripples: ripples(createCanvas, rng),
      glitter: [0, 1, 2].map(() => glitter(createCanvas, rng)),
      grain: grain(createCanvas, rng),
      clouds: clouds(createCanvas, rng),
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

  // Ripples that cross each other, and glitter that comes and goes. The
  // caller clips to where the water is.
  water(ctx: Ctx, bounds: Bounds, seconds: number) {
    const { ripples, glitter } = this.tiles;
    ctx.save();
    ctx.globalCompositeOperation = "soft-light";
    ctx.globalAlpha = 1;
    this.cover(ctx, bounds, ripples, 1, seconds * 6, seconds * 2.4);
    this.cover(ctx, bounds, ripples, 1.7, -seconds * 4.5, seconds * 3.1);
    ctx.globalCompositeOperation = "lighter";
    glitter.forEach((tile, index) => {
      // Each set of points lights up in turn, and is dark most of the time
      const phase = Math.sin(seconds * 1.9 + (index * Math.PI * 2) / 3);
      const alpha = Math.max(0, phase) ** 3;
      if (alpha > 0.02) {
        ctx.globalAlpha = alpha * 0.9;
        this.cover(
          ctx,
          bounds,
          tile,
          1,
          seconds * 3 + index * 71,
          seconds * 1.2 + index * 37
        );
      }
    });
    ctx.restore();
  }

  // Shallow water along a shore, and foam on the beach, that comes in and
  // goes out. The lines of the shore are on the grid of tiles, and so is
  // the canvas. Half of each line is on the land: the caller clips to where
  // the water is.
  shore(ctx: Ctx, shore: Path2D, seconds: number) {
    ctx.save();
    ctx.lineCap = "round";
    ctx.strokeStyle = SHALLOWS;
    for (const width of [1.7, 1.4, 1.1, 0.8, 0.5, 0.25]) {
      ctx.lineWidth = width;
      ctx.stroke(shore);
    }
    ctx.strokeStyle = SURF;
    ctx.lineWidth = 0.13 + 0.07 * Math.sin(seconds * 1.3);
    ctx.stroke(shore);
    ctx.restore();
  }

  ground(ctx: Ctx, bounds: Bounds) {
    this.cover(ctx, bounds, this.tiles.grain, 1, 0, 0);
  }

  clouds(ctx: Ctx, bounds: Bounds, seconds: number) {
    ctx.save();
    ctx.globalCompositeOperation = "multiply";
    this.cover(
      ctx,
      bounds,
      this.tiles.clouds,
      CLOUD_SCALE,
      seconds * 16,
      seconds * 5
    );
    ctx.restore();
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
