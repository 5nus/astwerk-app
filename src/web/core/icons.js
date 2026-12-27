// Line icons on a 24 × 24 grid, drawn after Lucide (ISC licence).
import { raw } from "./dom.js";

const PAGE = "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z", FOLD = "M14 2v6h6";
const FOLDER = "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z";
const TRAY = "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4";
const box = (x, y, width, height, rx) => `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${rx}"/>`;
const dot = (cx, cy, r) => `<circle cx="${cx}" cy="${cy}" r="${r}"/>`;
const path = (...lines) => lines.map((d) => `<path d="${d}"/>`).join("");
const RING = dot(12, 12, 9);

const SHAPES = {
  archive: box(3, 4, 18, 4, 1) + path("M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8M10 12h4"),
  back: path("M19 12H5M12 19l-7-7 7-7"),
  check: path("M20 6 9 17l-5-5"),
  chevron: path("m9 18 6-6-6-6"),
  clock: RING + path("M12 7v5l3.5 2"),
  columns: box(3, 4, 18, 16, 2) + path("M9 4v16M15 4v16"),
  compass: RING + path("m15.5 8.5-2 5-5 2 2-5z"),
  copy: box(9, 9, 12, 12, 2) + path("M5 15V5a2 2 0 0 1 2-2h10"),
  dashboard: box(3, 3, 7, 9, 1.5) + box(14, 3, 7, 5, 1.5) + box(14, 12, 7, 9, 1.5) + box(3, 16, 7, 5, 1.5),
  decision: path("M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1zM4 22v-7"),
  document: path(PAGE, `${FOLD}M16 13H8M16 17H8M10 9H8`),
  down: path("m6 9 6 6 6-6"),
  download: path(`${TRAY}M7 10l5 5 5-5M12 15V3`),
  edit: path("M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"),
  expand: path("M4 10V4h6M4 4l6 6M20 14v6h-6m6 0-6-6M14 4h6v6m0-6-6 6M10 20H4v-6m0 6 6-6"),
  external: path("M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"),
  family: dot(12, 6, 3) + dot(5, 18, 3) + dot(19, 18, 3) + path("M10.4 8.6 6.6 15.4M13.6 8.6l3.8 6.8M8 18h8"),
  file: path(PAGE, FOLD),
  finding: path("M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z"),
  fit: path("M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3"),
  folder: path(FOLDER),
  folderPlus: path(FOLDER, "M12 11v5M9.5 13.5h5"),
  grid: box(3, 3, 7, 7, 1.5) + box(14, 3, 7, 7, 1.5) + box(3, 14, 7, 7, 1.5) + box(14, 14, 7, 7, 1.5),
  image: box(3, 3, 18, 18, 2.5) + dot(9, 9, 2) + path("m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"),
  keep: path(FOLDER, "m9 14 2 2 4-4"),
  lock: box(4, 11, 16, 10, 2) + path("M8 11V7a4 4 0 0 1 8 0v4"),
  menu: path("M4 6h16M4 12h16M4 18h16"),
  minus: path("M5 12h14"),
  more: dot(5, 12, 1.3) + dot(12, 12, 1.3) + dot(19, 12, 1.3),
  move: path(FOLDER, "M10 13.5h5M13 11l2.5 2.5L13 16"),
  note: path("M12 20h9", "M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"),
  outline: path("M8 6h13M11 12h10M11 18h10M3.5 6h.01M6.5 12h.01M6.5 18h.01"),
  panel: box(3, 3, 18, 18, 2) + path("M15 3v18"),
  pdf: path(PAGE, FOLD, "M8 13h1.5a1.5 1.5 0 0 1 0 3H8v-3zm0 3v2M13 13v5M13 13h1.2a1.8 1.8 0 0 1 0 5H13"),
  pin: path("M12 17v5M9 3h6l-1 6 3 3v2H7v-2l3-3z"),
  plug: path("M9 2v5M15 2v5M6 7h12v4a6 6 0 0 1-12 0zM12 17v5"),
  plus: path("M12 5v14M5 12h14"),
  question: RING + path("M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01"),
  refresh: path("M21 12a9 9 0 1 1-2.6-6.4L21 8M21 3v5h-5"),
  search: dot(11, 11, 7) + path("m20 20-3.5-3.5"),
  settings: path("M12.2 2h-.4a2 2 0 0 0-2 2v.2a2 2 0 0 1-1 1.7l-.4.3a2 2 0 0 1-2 0l-.2-.1a2 2 0 0 0-2.7.7l-.2.4a2 2 0 0 0 .7 2.7l.2.1a2 2 0 0 1 1 1.7v.6a2 2 0 0 1-1 1.7l-.2.1a2 2 0 0 0-.7 2.7l.2.4a2 2 0 0 0 2.7.7l.2-.1a2 2 0 0 1 2 0l.4.3a2 2 0 0 1 1 1.7v.2a2 2 0 0 0 2 2h.4a2 2 0 0 0 2-2v-.2a2 2 0 0 1 1-1.7l.4-.3a2 2 0 0 1 2 0l.2.1a2 2 0 0 0 2.7-.7l.2-.4a2 2 0 0 0-.7-2.7l-.2-.1a2 2 0 0 1-1-1.7v-.6a2 2 0 0 1 1-1.7l.2-.1a2 2 0 0 0 .7-2.7l-.2-.4a2 2 0 0 0-2.7-.7l-.2.1a2 2 0 0 1-2 0l-.4-.3a2 2 0 0 1-1-1.7V4a2 2 0 0 0-2-2z") + dot(12, 12, 3),
  shrink: path("M10 4v6H4m6 0L4 4m16 6h-6V4m0 6 6-6M4 14h6v6m0-6-6 6m10 0v-6h6m-6 0 6 6"),
  side: box(3, 4, 18, 16, 3) + path("M9 4v16"),
  sort: path("M3 6h11M3 11h8M3 16h5M18 5v14m-4-4 4 4 4-4"),
  source: path("M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7", "M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"),
  sparkle: path("M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2z"),
  task: RING + path("m8.5 12 2.5 2.5 4.5-5"),
  topic: box(3, 3, 6, 6, 1.5) + box(14, 14, 7, 7, 1.5) + path("M6 9v5a3.5 3.5 0 0 0 3.5 3.5H14"),
  trash: path("M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"),
  trashBin: '<path d="M5.5 9h13l-1 11a2 2 0 0 1-2 1.8h-7a2 2 0 0 1-2-1.8z" fill="currentColor" fill-opacity=".16"/>' + box(3.5, 5.5, 17, 3.5, 1.25) + path("M9 5.5V4a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 4v1.5M9.5 12.5l.35 5.5m4.65-5.5-.35 5.5"),
  tree: box(9, 2.5, 6, 5, 1.2) + box(2.5, 16.5, 6, 5, 1.2) + box(15.5, 16.5, 6, 5, 1.2) + path("M12 7.5v4.5M5.5 16.5V14a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v2.5"),
  up: path("m18 15-6-6-6 6"),
  upload: path(`${TRAY}M17 8l-5-5-5 5M12 3v12`),
  x: path("M18 6 6 18M6 6l12 12"),
};

export const icon = (name, size = 16) => raw(`<svg class="i" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${SHAPES[name] ?? ""}</svg>`);
