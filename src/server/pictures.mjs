// Pictures as small WebP files. Their size is read from the header before
// anything is decoded, because a small file can unfold to gigabytes.
import { UserError, missing } from "./errors.mjs";
import { identify } from "./file-types.mjs";
import { alpha } from "./limits.mjs";

const PIXELS = alpha() ? 12_000_000 : 50_000_000, QUALITY = 82;
/** Longer sides do not fit into a WebP file. */
export const SIDE = 16_383;

/** How a camera was held, from the Exif data of a JPEG: 1 (upright) to 8, or null. */
function orientationOf(exif) {
  if (exif.toString("latin1", 0, 4) !== "Exif") return null;
  const data = exif.subarray(6), order = data.toString("latin1", 0, 2) === "II" ? "LE" : "BE", short = (at) => data[`readUInt16${order}`](at);
  try {
    const list = data[`readUInt32${order}`](4);
    for (let n = short(list), at = list + 2; n > 0; n--, at += 12) if (short(at) === 0x0112) return short(at + 8) >= 1 && short(at + 8) <= 8 ? short(at + 8) : 1;
  } catch { /* cut short */ }
  return null;
}
function jpegSize(bytes) {
  let orientation = 1;
  for (let at = 2; at + 9 < bytes.length;) {
    const marker = bytes[at + 1];
    if (bytes[at] !== 0xff || marker === 0xff) { at++; continue; }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { at += 2; continue; } // these stand alone
    const length = bytes.readUInt16BE(at + 2);
    // Other programs add blocks of the same kind behind it.
    if (marker === 0xe1) orientation = orientationOf(bytes.subarray(at + 4, at + 2 + length)) ?? orientation;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return [bytes.readUInt16BE(at + 7), bytes.readUInt16BE(at + 5), orientation];
    if (marker === 0xda || length < 2) break;
    at += 2 + length;
  }
  return [];
}
function webpSize(bytes) {
  const kind = bytes.toString("latin1", 12, 16), packed = bytes.readUInt32LE(21);
  if (kind === "VP8 ") return [bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff];
  if (kind === "VP8L") return [(packed & 0x3fff) + 1, ((packed >> 14) & 0x3fff) + 1];
  return kind === "VP8X" ? [bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1] : [];
}
export function sizeOf(bytes) {
  const starts = (sign, at = 0) => bytes.toString("latin1", at, at + sign.length) === sign, { length } = bytes;
  const [width, height, orientation = 1] = starts("\x89PNG") && length >= 24 ? [bytes.readUInt32BE(16), bytes.readUInt32BE(20)] : starts("GIF") && length >= 10 ? [bytes.readUInt16LE(6), bytes.readUInt16LE(8)]
    : starts("RIFF") && starts("WEBP", 8) && length >= 30 ? webpSize(bytes) : starts("\xff\xd8") ? jpegSize(bytes) : [];
  if (!width || !height) throw new UserError("Die Bildgröße lässt sich nicht lesen (beschädigtes Bild).", 415);
  return { width, height, orientation, ...(orientation >= 5 ? { displayWidth: height, displayHeight: width } : { displayWidth: width, displayHeight: height }) };
}

/** The package that draws. It is optional: without it there are no pictures. */
export async function drawing() {
  try { return await import("@napi-rs/canvas"); } catch { throw new UserError("Vorschaubilder sind in dieser Installation nicht verfügbar.", 501); }
}
export const webp = (canvas) => canvas.encode("webp", QUALITY);

/** The picture upright and at most `width` wide. */
export async function thumbnail(bytes, width) {
  const size = sizeOf(bytes);
  if (size.width * size.height > PIXELS) throw new UserError(`Das Bild ist mit ${size.width} × ${size.height} Pixeln zu groß für eine Vorschau.`, 413);
  // The package has already turned a photo upright.
  const { createCanvas, loadImage } = await drawing(), image = await loadImage(bytes), scale = Math.min(1, width / image.width, SIDE / image.height);
  const canvas = createCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
  canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
  return webp(canvas);
}

/** Whether the bytes are a picture that can be drawn, whatever they are called. */
export function isPicture(bytes, name) {
  try { return identify(bytes, { name }).category === "image"; } catch { return false; }
}
/** A picture inside an opened Office file. */
export function embedded(office, part) {
  const picture = office.read(part);
  if (!picture) throw missing("Diesen Teil enthält das Dokument nicht.");
  if (!isPicture(picture, part)) throw new UserError("Dieses eingebettete Bildformat wird nicht unterstützt.", 415);
  return picture;
}
