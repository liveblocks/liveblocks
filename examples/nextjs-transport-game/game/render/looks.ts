import type { Climate } from "../climate";

export type TreeKind =
  | "round"
  | "conifer"
  | "snowy"
  | "palm"
  | "cactus"
  | "birch"
  | "poplar"
  | "bush"
  | "roundAutumn"
  | "tallSpruce"
  | "bare"
  | "snowBush"
  | "roundSnowCap"
  | "acacia"
  | "thornBush"
  | "barrelCactus"
  | "datePalm"
  | "emergent"
  | "banana"
  | "fernBush"
  | "roundDark";

export type TreeSpec = { kind: TreeKind; color: string; weight: number };

// What a climate looks like: the colors of the ground, what houses are
// built of, and what grows there
export type Look = {
  grass: string;
  // Ground with trees on it
  wooded: string;
  // The shore
  sand: string;
  water: string;
  lawn: string;
  // What grows on farmland, one for each of the `CROPS` in `fields.ts`: bare
  // soil, the standing crop between furrows, and the darker furrow itself.
  crops: { soil: string; crop: string; furrow: string }[];
  // Houses and small blocks of flats pick their colors from these
  walls: string[];
  roofs: string[];
  // Houses have flat roofs instead of pitched ones
  flatRoofs: boolean;
  // The two kinds of tree that grow here. Woods are a mix of both.
  leafy: { kind: TreeKind; color: string };
  conifer: { kind: TreeKind; color: string };
  trees: TreeSpec[];
};

export const LOOKS: Record<Climate, Look> = {
  normal: {
    grass: "#7fbb58",
    wooded: "#6fae50",
    sand: "#e3d4a2",
    water: "#4b90d2",
    lawn: "#93cf6b",
    // Yellow grain and corn: warm soil, gold bands, darker furrows
    crops: [
      { soil: "#8eb852", crop: "#b8dc62", furrow: "#6f9838" },
      { soil: "#92bc56", crop: "#bcde66", furrow: "#739e3c" },
      { soil: "#94be58", crop: "#bee068", furrow: "#75a03e" },
      { soil: "#8cb654", crop: "#b6dc60", furrow: "#6e9a3a" },
    ],
    walls: ["#f3ead9", "#e6d3b8", "#f7f2e8", "#dcb99c"],
    roofs: ["#b4533c", "#8c5a44", "#5f6b7a", "#a8452f"],
    flatRoofs: false,
    leafy: { kind: "round", color: "#4f9a3f" },
    conifer: { kind: "conifer", color: "#2f7a4a" },
    trees: [
      { kind: "round", color: "#4f9a3f", weight: 26 },
      { kind: "conifer", color: "#2f7a4a", weight: 22 },
      { kind: "birch", color: "#8fcf5a", weight: 18 },
      { kind: "poplar", color: "#5aaa48", weight: 14 },
      { kind: "bush", color: "#3d8f38", weight: 14 },
      { kind: "roundAutumn", color: "#c47a3a", weight: 6 },
    ],
  },
  // Timber houses, painted, with snow on their roofs
  snow: {
    grass: "#f0f4f7",
    wooded: "#e3ebf0",
    sand: "#cfd9e1",
    water: "#4f86bd",
    lawn: "#e8eff3",
    crops: [
      { soil: "#ecefa8", crop: "#f4f0b0", furrow: "#d8dcb0" },
      { soil: "#eef1aa", crop: "#f6f2b2", furrow: "#dadeb2" },
      { soil: "#e8eba4", crop: "#f0ecb0", furrow: "#d4d8ae" },
      { soil: "#eaeca6", crop: "#f2eeae", furrow: "#d6d8b0" },
    ],
    walls: ["#b9543f", "#d9b48c", "#ece4d6", "#8a6a55"],
    roofs: ["#f6f9fb", "#e7eef4", "#f6f9fb", "#dce6ee"],
    flatRoofs: false,
    leafy: { kind: "snowy", color: "#3c7d5c" },
    conifer: { kind: "snowy", color: "#2b6a4b" },
    trees: [
      { kind: "snowy", color: "#2b6a4b", weight: 24 },
      { kind: "tallSpruce", color: "#285f42", weight: 20 },
      { kind: "roundSnowCap", color: "#3c7d5c", weight: 18 },
      { kind: "bare", color: "#4a4038", weight: 16 },
      { kind: "snowBush", color: "#3a6e52", weight: 14 },
      { kind: "birch", color: "#6a9a58", weight: 8 },
    ],
  },
  // Whitewashed and mud brick houses with flat roofs
  desert: {
    grass: "#e2c88c",
    wooded: "#dbbf82",
    sand: "#f0dfb4",
    water: "#3f9fc4",
    lawn: "#b9c77a",
    crops: [
      { soil: "#e6cf90", crop: "#ecdc98", furrow: "#c8b878" },
      { soil: "#e8d194", crop: "#eede9c", furrow: "#caba7c" },
      { soil: "#e4cd8c", crop: "#eadc94", furrow: "#c6b674" },
      { soil: "#e2cb88", crop: "#e8da92", furrow: "#c4b472" },
    ],
    walls: ["#f4e6c8", "#e2c296", "#f9f1df", "#d3a074"],
    roofs: ["#dcbd92", "#c7946a", "#e8d6b2", "#b67c54"],
    flatRoofs: true,
    leafy: { kind: "palm", color: "#5a9a45" },
    conifer: { kind: "cactus", color: "#5c9458" },
    trees: [
      { kind: "cactus", color: "#5c9458", weight: 22 },
      { kind: "palm", color: "#5a9a45", weight: 20 },
      { kind: "acacia", color: "#6a9a40", weight: 18 },
      { kind: "thornBush", color: "#8a7a45", weight: 16 },
      { kind: "barrelCactus", color: "#4f8a50", weight: 14 },
      { kind: "datePalm", color: "#4a8f3c", weight: 10 },
    ],
  },
  // Wooden houses under thatch and painted tin
  jungle: {
    grass: "#63b34b",
    wooded: "#4c9b3b",
    sand: "#e6d9a2",
    water: "#3a94b5",
    lawn: "#7cc45c",
    crops: [
      { soil: "#6fbe52", crop: "#7ed05c", furrow: "#4a9438" },
      { soil: "#71c054", crop: "#80d25e", furrow: "#4c963a" },
      { soil: "#6dbc50", crop: "#7cce58", furrow: "#489436" },
      { soil: "#70bf53", crop: "#7fd15b", furrow: "#4b9739" },
    ],
    walls: ["#d8b688", "#f0e3c2", "#c38e5e", "#e8d6a6"],
    roofs: ["#c4a45c", "#a98840", "#5f8c58", "#b5533c"],
    flatRoofs: false,
    leafy: { kind: "round", color: "#2f8f3c" },
    conifer: { kind: "palm", color: "#3f9a3f" },
    trees: [
      { kind: "round", color: "#2f8f3c", weight: 22 },
      { kind: "palm", color: "#3f9a3f", weight: 20 },
      { kind: "emergent", color: "#256a30", weight: 18 },
      { kind: "banana", color: "#4faf44", weight: 16 },
      { kind: "fernBush", color: "#1f7a32", weight: 14 },
      { kind: "roundDark", color: "#1a6b28", weight: 10 },
    ],
  },
};
