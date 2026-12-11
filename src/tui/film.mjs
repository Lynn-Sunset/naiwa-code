import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { encodeGraphics, quadrantTile } from './portrait.mjs';

export const filmInterval = 125;
const program = [
  { id: 'pot-encore', start: 0, length: 64 },
  { id: 'return-mail', start: 64, length: 64 },
  { id: 'runaway-shadow', start: 128, length: 64 },
  { id: 'star-delivery', start: 192, length: 160 },
];
export const filmLength = program.at(-1).start + program.at(-1).length;

function loadReel(reel) {
  if (reel.frames) return reel;
  const source = new URL('../../assets/' + reel.id + '.json.gz', import.meta.url);
  const { width, height, title, shots, frameMs, palette, pixels } = JSON.parse(gunzipSync(readFileSync(source)));
  const frames = Buffer.from(pixels, 'base64'), area = width * height;
  const length = frames.length / area;
  if (!Number.isSafeInteger(length) || length !== reel.length || frameMs !== filmInterval) {
    throw new Error('Invalid film dimensions or frame interval in ' + reel.id);
  }
  const colors = palette.map(hex => parseInt(hex, 16));
  const brightness = colors.map(c => (c >> 16) * 0.21 + ((c >> 8) & 255) * 0.72 + (c & 255) * 0.07);
  return Object.assign(reel, { title, shots, frameMs, width, height, area, frames, colors, brightness, cellCache: new Map() });
}

export function filmStart(id) {
  return program.find(reel => reel.id === id)?.start ?? 0;
}

function filmAt(tick) {
  return program.findLast(reel => reel.start <= tick % filmLength);
}

export function nextFilm(tick) {
  return program.find(reel => reel.start > tick % filmLength) ?? program[0];
}

const shades = Array.from('  .:;+*#%@', (ch, i) => ({ ch, fg: '#FFFFFF', bg: '#000000', bold: i >= 7 }));
const xMaps = new Map();
function sampleX(filmW, w) {
  const key = (filmW << 12) | w;
  let map = xMaps.get(key);
  if (!map) {
    const west = new Int16Array(w), east = new Int16Array(w);
    const ratio = filmW / w;
    for (let cx = 0; cx < w; cx++) {
      west[cx] = Math.floor((cx + 0.25) * ratio);
      east[cx] = Math.floor((cx + 0.75) * ratio);
    }
    map = { west, east };
    if (xMaps.size >= 64) xMaps.clear();
    xMaps.set(key, map);
  }
  return map;
}

function cell({ brightness, colors, cellCache }, a, b, c, d, mono) {
  if (mono) {
    const light = (brightness[a] + brightness[b] + brightness[c] + brightness[d]) / 4;
    return shades[Math.round(light / 255 * (shades.length - 1))];
  }
  const key = ((a << 24) | (b << 16) | (c << 8) | d);
  let value = cellCache.get(key);
  if (!value) {
    value = quadrantTile([colors[a], colors[b], colors[c], colors[d]]);
    if (cellCache.size >= 8192) cellCache.clear();
    cellCache.set(key, value);
  }
  return value;
}

export function drawFilm(canvas, tick, x, y, columns, rows, depth) {
  if (columns < 8 || rows < 3) return false;
  const reel = loadReel(filmAt(tick));
  const { width: filmW, height: filmH, frames, area } = reel;
  const index = tick % filmLength - reel.start, offset = index * area;
  // Two vertical pixels occupy one terminal cell. Keep the camera framing when resized.
  const scale = Math.min(columns / filmW, rows * 2 / filmH);
  const w = Math.max(1, Math.round(filmW * scale)), h = Math.max(1, Math.round(filmH * scale / 2));
  const left = x + Math.floor((columns - w) / 2), top = y + Math.floor((rows - h) / 2);
  canvas.fill(x, y, columns, rows, canvas.theme.side);
  const { west: westX, east: eastX } = sampleX(filmW, w);
  const mono = depth <= 1;
  const yRatio = filmH / h;
  for (let cy = 0; cy < h; cy++) {
    const north = offset + Math.floor((cy + 0.25) * yRatio) * filmW;
    const south = offset + Math.floor((cy + 0.75) * yRatio) * filmW;
    const row = canvas.grid[top + cy];
    for (let cx = 0; cx < w; cx++) {
      const west = westX[cx], east = eastX[cx];
      row[left + cx] = cell(reel, frames[north + west], frames[north + east], frames[south + west], frames[south + east], mono);
    }
  }
  return true;
}

export function renderFilmSixel(tick, cols, rows, cellW, cellH, theme, protocol = 'sixel') {
  if (cols < 8 || rows < 3) return '';
  const pw = cols * cellW;
  const ph = Math.floor((rows * cellH) / 6) * 6;
  if (pw < 24 || ph < 18) return '';
  const reel = loadReel(filmAt(tick));
  const { width: filmW, height: filmH, frames, area, colors } = reel;
  const index = tick % filmLength - reel.start, offset = index * area;
  const scale = Math.min(pw / filmW, ph / filmH);
  const w = Math.max(1, Math.round(filmW * scale));
  const h = Math.max(1, Math.round(filmH * scale));
  const left = Math.floor((pw - w) / 2), top = Math.floor((ph - h) / 2);
  const bgRgb = parseInt(theme.side.slice(1), 16);
  const palette = [bgRgb, ...colors];
  const fb = new Uint8Array(pw * ph);
  const invX = filmW / w, invY = filmH / h;
  const srcX = new Int16Array(w);
  for (let x = 0; x < w; x++) srcX[x] = Math.min(filmW - 1, Math.floor(x * invX));
  for (let y = 0; y < h; y++) {
    const srcRow = offset + Math.min(filmH - 1, Math.floor(y * invY)) * filmW;
    const dstRow = (top + y) * pw + left;
    for (let x = 0; x < w; x++) fb[dstRow + x] = 1 + frames[srcRow + srcX[x]];
  }
  return encodeGraphics(fb, pw, ph, palette, protocol, cols, rows, 1);
}
