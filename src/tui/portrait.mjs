import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const art = JSON.parse(readFileSync(new URL('../../assets/portraits.json', import.meta.url), 'utf8'));
const quadrants = ' ▘▝▀▖▌▞▛▗▚▐▜▄▙▟█';
const hex = value => '#' + value.toString(16).padStart(6, '0');
const number = color => parseInt(color.slice(1), 16);
for (const pose of Object.values(art)) {
  for (const frame of pose.frames) {
    frame.data = Buffer.from(frame.pixels, 'base64');
    frame.rgb = [null, ...frame.palette.map(number)];
  }
}

const mark = [
  '    yyyyyyyy    ',
  '   yggyyyyggy   ',
  '  ygppyyyyppgy  ',
  '  yyyyddddyyyy  ',
  ' yyyyccccccyyyy ',
  ' yytccccccccyty ',
];
const enamel = {
  y: 0xF5D279, g: 0x96BC72, p: 0x18221C,
  d: 0xB88E4C, c: 0xECDEBC, t: 0x7A6852,
};
export const markWidth = mark[0].length / 2;

const markCache = new Map();
export function drawMark(c, x, y, depth) {
  if (depth <= 1) {
    for (const [i, part] of ['  .---. ', ' (o _ o)', '  \\___/ '].entries())
      c.text(x, y + i, part, c.theme.text, { bold: true });
    return;
  }
  const bg = c.grid[y]?.[x]?.bg ?? c.theme.base;
  let tiles = markCache.get(bg);
  if (!tiles) {
    const bgNum = number(bg);
    tiles = [];
    for (let i = 0; i < mark.length; i += 2) {
      const row = [];
      for (let j = 0; j < markWidth; j++) {
        const col = j * 2;
        row.push(quadrantTile([
          enamel[mark[i][col]] ?? bgNum,
          enamel[mark[i][col + 1]] ?? bgNum,
          enamel[mark[i + 1][col]] ?? bgNum,
          enamel[mark[i + 1][col + 1]] ?? bgNum,
        ]));
      }
      tiles.push(row);
    }
    if (markCache.size >= 16) markCache.clear();
    markCache.set(bg, tiles);
  }
  for (let i = 0; i < tiles.length; i++) {
    const row = c.grid[y + i];
    if (!row) continue;
    const line = tiles[i];
    for (let j = 0; j < markWidth; j++) if (row[x + j]) row[x + j] = line[j];
  }
}

const red = n => n >> 16;
const green = n => (n >> 8) & 255;
const blue = n => n & 255;
const rgb = (r, g, b) => (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b);
const partitionMasks = [1, 2, 4, 8, 3, 5, 6];

// Each terminal cell can show two colors in any of the sixteen quadrant patterns.
// Evaluates all 7 exact 2-color partitions weighted by perceptual RGB distance.
export function quadrantTile(colors) {
  const c0 = colors[0], c1 = colors[1], c2 = colors[2], c3 = colors[3];
  if (c0 === c1 && c0 === c2 && c0 === c3) {
    const same = hex(c0);
    return { ch: ' ', fg: same, bg: same, bold: false };
  }
  const rs0 = c0 >> 16, gs0 = (c0 >> 8) & 255, bs0 = c0 & 255;
  const rs1 = c1 >> 16, gs1 = (c1 >> 8) & 255, bs1 = c1 & 255;
  const rs2 = c2 >> 16, gs2 = (c2 >> 8) & 255, bs2 = c2 & 255;
  const rs3 = c3 >> 16, gs3 = (c3 >> 8) & 255, bs3 = c3 & 255;
  const rs = [rs0, rs1, rs2, rs3];
  const gs = [gs0, gs1, gs2, gs3];
  const bs = [bs0, bs1, bs2, bs3];
  let bestErr = Infinity, bestMask = 1;
  let bestFr = 0, bestFg = 0, bestFb = 0, bestBr = 0, bestBg = 0, bestBb = 0;
  for (let p = 0; p < 7; p++) {
    const mask = partitionMasks[p];
    let fr = 0, fg = 0, fb = 0, fn = 0;
    let br = 0, bg = 0, bb = 0, bn = 0;
    for (let i = 0; i < 4; i++) {
      if (mask & (1 << i)) { fr += rs[i]; fg += gs[i]; fb += bs[i]; fn++; }
      else { br += rs[i]; bg += gs[i]; bb += bs[i]; bn++; }
    }
    const mfr = fr / fn, mfg = fg / fn, mfb = fb / fn;
    const mbr = br / bn, mbg = bg / bn, mbb = bb / bn;
    let err = 0;
    for (let i = 0; i < 4; i++) {
      const dr = rs[i] - ((mask & (1 << i)) ? mfr : mbr);
      const dg = gs[i] - ((mask & (1 << i)) ? mfg : mbg);
      const db = bs[i] - ((mask & (1 << i)) ? mfb : mbb);
      err += 2 * dr * dr + 4 * dg * dg + 3 * db * db;
    }
    if (err < bestErr) {
      bestErr = err; bestMask = mask;
      bestFr = mfr; bestFg = mfg; bestFb = mfb;
      bestBr = mbr; bestBg = mbg; bestBb = mbb;
    }
  }
  return {
    ch: quadrants[bestMask],
    fg: hex(rgb(bestFr, bestFg, bestFb)),
    bg: hex(rgb(bestBr, bestBg, bestBb)),
    bold: false,
  };
}

export function encodeSixel(fb, w, h, paletteRgb) {
  let out = '\x1bP0;1;0q"1;1;' + w + ';' + h;
  const palLen = paletteRgb.length;
  const usedGlobal = new Uint8Array(palLen);
  for (let i = 0; i < fb.length; i++) usedGlobal[fb[i]] = 1;
  for (let i = 0; i < palLen; i++) {
    if (!usedGlobal[i]) continue;
    const c = paletteRgb[i];
    out += '#' + i + ';2;' + Math.round((c >> 16) * 100 / 255) + ';' +
      Math.round(((c >> 8) & 255) * 100 / 255) + ';' + Math.round((c & 255) * 100 / 255);
  }
  const used = new Uint8Array(palLen);
  const bits = new Uint8Array(w);
  for (let band = 0; band < h; band += 6) {
    used.fill(0);
    const maxDy = Math.min(6, h - band);
    for (let dy = 0; dy < maxDy; dy++) {
      const row = (band + dy) * w;
      for (let x = 0; x < w; x++) used[fb[row + x]] = 1;
    }
    let firstColor = true;
    for (let ci = 0; ci < palLen; ci++) {
      if (!used[ci]) continue;
      if (!firstColor) out += '$';
      firstColor = false;
      out += '#' + ci;
      bits.fill(0);
      for (let dy = 0; dy < maxDy; dy++) {
        const bit = 1 << dy;
        const row = (band + dy) * w;
        for (let x = 0; x < w; x++) if (fb[row + x] === ci) bits[x] |= bit;
      }
      let end = w;
      while (end > 0 && bits[end - 1] === 0) end--;
      let x = 0;
      while (x < end) {
        const v = bits[x];
        let run = 1;
        while (x + run < end && bits[x + run] === v) run++;
        const ch = String.fromCharCode(63 + v);
        out += run >= 4 ? '!' + run + ch : ch.repeat(run);
        x += run;
      }
    }
    if (band + 6 < h) out += '-';
  }
  return out + '\x1b\\';
}

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  crcTable[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const chunk = Buffer.allocUnsafe(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, 4, 'ascii');
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + data.length)), 8 + data.length);
  return chunk;
}
const pngSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function encodeIndexedPng(fb, w, h, paletteRgb) {
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 3; // indexed-color (PLTE)
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

  const palCount = Math.min(256, Math.max(1, paletteRgb.length));
  const plte = Buffer.allocUnsafe(palCount * 3);
  for (let i = 0; i < palCount; i++) {
    const c = paletteRgb[i] ?? 0;
    plte[i * 3] = (c >> 16) & 255;
    plte[i * 3 + 1] = (c >> 8) & 255;
    plte[i * 3 + 2] = c & 255;
  }

  const raw = Buffer.allocUnsafe((w + 1) * h);
  for (let y = 0; y < h; y++) {
    const dst = y * (w + 1);
    raw[dst] = 0; // filter: None
    raw.set(fb.subarray(y * w, (y + 1) * w), dst + 1);
  }
  const idat = deflateSync(raw, { level: 1 });
  return Buffer.concat([pngSig, pngChunk('IHDR', ihdr), pngChunk('PLTE', plte), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

export function encodeKitty(fb, w, h, paletteRgb, cols, rows, imageId = 1) {
  const b64 = encodeIndexedPng(fb, w, h, paletteRgb).toString('base64');
  const chunkSize = 4096;
  let out = '';
  for (let offset = 0; offset < b64.length; offset += chunkSize) {
    const chunk = b64.slice(offset, offset + chunkSize);
    const more = offset + chunkSize < b64.length ? 1 : 0;
    if (offset === 0) {
      out += `\x1b_Ga=T,f=100,i=${imageId},p=1,q=2,c=${cols},r=${rows},C=1,m=${more};${chunk}\x1b\\`;
    } else {
      out += `\x1b_Gm=${more};${chunk}\x1b\\`;
    }
  }
  return out;
}

export function encodeITerm2(fb, w, h, paletteRgb, cols, rows) {
  const b64 = encodeIndexedPng(fb, w, h, paletteRgb).toString('base64');
  return `\x1b]1337;File=inline=1;width=${cols};height=${rows};preserveAspectRatio=0:${b64}\x07`;
}

export function encodeGraphics(fb, w, h, paletteRgb, protocol = 'sixel', cols = 1, rows = 1, imageId = 1) {
  if (protocol === 'kitty') return encodeKitty(fb, w, h, paletteRgb, cols, rows, imageId);
  if (protocol === 'iterm2') return encodeITerm2(fb, w, h, paletteRgb, cols, rows);
  if (protocol === 'sixel') return encodeSixel(fb, w, h, paletteRgb);
  return '';
}

export function clearGraphics(protocol, imageId = 1) {
  return protocol === 'kitty' ? `\x1b_Ga=d,d=I,i=${imageId},q=2\x1b\\` : '';
}

export function detectGraphicsProtocol(env = process.env) {
  const explicit = (env.NAIWA_GRAPHICS || '').trim().toLowerCase();
  if (env.NAIWA_SIXEL === '0' || explicit === '0' || explicit === 'off' || explicit === 'unicode') return '';
  if (explicit === 'kitty' || explicit === 'iterm2' || explicit === 'sixel') return explicit;
  if (env.KITTY_WINDOW_ID || env.TERM === 'xterm-kitty' || env.TERM_PROGRAM === 'ghostty' || env.TERM_PROGRAM === 'WezTerm') return 'kitty';
  if (env.TERM_PROGRAM === 'iTerm.app' || env.LC_TERMINAL === 'iTerm2') return 'iterm2';
  return '';
}

function timedFrame(tick, durations) {
  let total = 0;
  for (const d of durations) total += d;
  let rem = (Math.max(0, tick | 0)) % total;
  for (let i = 0; i < durations.length; i++) {
    if (rem < durations[i]) return i;
    rem -= durations[i];
  }
  return 0;
}

export function actionMotion(action, tick, facing = -1, reduceMotion = false, moving = false) {
  const staticPose = {
    fish: 'fish', tea: 'tea', sleep: 'sleep', sing: 'sing', stretch: 'stretch',
    roll: 'roll', hop: 'hop', tool: 'tool', cycle: 'tool', thinking: 'thinking',
    think: 'thinking', done: 'done', laugh: 'done', tickle: 'done', celebrate: 'celebrate',
  }[action] || 'idle';
  if (reduceMotion) {
    return { pose: staticPose, frame: 0, scaleX: 1, scaleY: 1, shear: 0, sink: 0, hop: 0, fx: '', splash: 0 };
  }
  const t = Math.max(0, tick | 0);
  const dir = facing < 0 ? -1 : 1;
  switch (action) {
    case 'fish': {
      // 4 real 3D frames: cast/wait -> tug -> reel up blue fish -> happy grin
      const frame = timedFrame(t, [12, 6, 7, 13]);
      return { pose: 'fish', frame, scaleX: 1, scaleY: 1, shear: 0, sink: 0, hop: 0, fx: '', splash: frame === 2 && (t % 38 === 19) ? 2 : 0 };
    }
    case 'tea': {
      // 4 real 3D frames: hold cup -> raise cup -> closed-eye sip -> blissful smile
      const frame = timedFrame(t, [9, 6, 11, 10]);
      return { pose: 'tea', frame, scaleX: 1, scaleY: 1, shear: 0, sink: 0, hop: 0, fx: '', splash: 0 };
    }
    case 'sleep': {
      // 4 real 3D frames: drowsy -> peaceful smile -> cheek on paw -> soft exhale
      const frame = timedFrame(t, [10, 10, 15, 10]);
      const b = Math.sin(t * 0.2);
      return { pose: 'sleep', frame, scaleX: 1.01 - b * 0.015, scaleY: 0.99 + b * 0.02, shear: 0, sink: 0, hop: 0, fx: '', splash: 0 };
    }
    case 'sing': {
      // 4 real 3D headphone frames with gentle rhythmic head-bob
      const frame = Math.floor(t / 5) % 4;
      return { pose: 'sing', frame, scaleX: 1, scaleY: 0.99 + Math.abs(Math.cos(t * 0.45)) * 0.03, shear: Math.sin(t * 0.45) * 0.05, sink: 0, hop: 0, fx: '', splash: 0 };
    }
    case 'stretch': {
      // 4 real 3D frames: raise arms -> overhead yawn -> side stretch -> relaxed smile
      const frame = timedFrame(t, [7, 11, 9, 10]);
      return { pose: 'stretch', frame, scaleX: 1, scaleY: 1, shear: 0, sink: 0, hop: 0, fx: '', splash: 0 };
    }
    case 'roll': {
      // 10 real 3D frames: tumble backward onto back & kick feet laughing
      const p = t % 34;
      const frame = p < 10 ? p : p < 26 ? 6 + ((p - 10) % 4) : Math.max(0, 9 - Math.floor((p - 26) * 1.2));
      return { pose: 'roll', frame, scaleX: 1, scaleY: 1, shear: 0, sink: 0, hop: 0, fx: '', splash: p === 4 ? 2 : 0 };
    }
    case 'swim': {
      const p = Math.sin(t * 0.45);
      const blink = t % 36;
      const frame = blink < 7 ? blink : 0;
      return { pose: 'idle', frame, scaleX: 1.02, scaleY: 0.97 + Math.cos(t * 0.45) * 0.03, shear: dir * (0.07 + p * 0.04), sink: 0.34 + Math.sin(t * 0.32) * 0.03, hop: 0, fx: 'swim', splash: 0 };
    }
    case 'hop':
      return { pose: 'hop', frame: 1 + (Math.floor(t / 2) % 5), scaleX: 1, scaleY: 1, shear: 0, sink: 0, hop: Math.abs(Math.sin(t * 0.5)) * 0.9, fx: '', splash: 0 };
    case 'tool':
    case 'cycle':
      return { pose: 'tool', frame: t, scaleX: 1, scaleY: 0.99 + Math.sin(t * 0.9) * 0.015, shear: dir * 0.05, sink: 0, hop: 0, fx: '', splash: 0 };
    case 'thinking':
    case 'think':
      return { pose: 'thinking', frame: 0, scaleX: 1, scaleY: 0.99 + Math.sin(t * 0.22) * 0.02, shear: Math.sin(t * 0.18) * 0.04, sink: 0, hop: 0, fx: '', splash: 0 };
    case 'alert':
      return { pose: 'thinking', frame: 0, scaleX: 1, scaleY: 1.01 + Math.abs(Math.sin(t * 0.6)) * 0.03, shear: Math.sin(t * 0.6) * 0.06, sink: 0, hop: 0, fx: 'alert', splash: 0 };
    case 'tickle':
      return { pose: 'done', frame: 1 + (Math.floor(t / 2) % 14), scaleX: 1, scaleY: 1, shear: Math.sin(t * 0.8) * 0.06, sink: 0, hop: 0, fx: 'tickle', splash: 0 };
    case 'done':
    case 'laugh':
      return { pose: 'done', frame: 1 + (Math.floor(t / 2) % 14), scaleX: 1, scaleY: 1, shear: 0, sink: 0, hop: 0, fx: 'happy', splash: 0 };
    case 'celebrate':
      return { pose: 'celebrate', frame: Math.floor(t / 2), scaleX: 1, scaleY: 1, shear: 0, sink: 0, hop: Math.abs(Math.sin(t * 0.55)) * 1.25, fx: 'happy', splash: 0 };
    default: {
      // Calm standing & natural blinking (or gentle waddle while walking)
      const blink = t % 38;
      const frame = blink < 7 ? blink : 0;
      if (moving) {
        const w = Math.sin(t * 0.65), step = Math.abs(Math.cos(t * 0.65));
        return { pose: 'idle', frame: 0, scaleX: 1.02 - step * 0.03, scaleY: 0.97 + step * 0.04, shear: w * 0.09, sink: 0, hop: 0, fx: 'firefly', splash: 0 };
      }
      const b = Math.sin(t * 0.22);
      return { pose: 'idle', frame, scaleX: 1.01 - b * 0.015, scaleY: 0.99 + b * 0.02, shear: 0, sink: 0, hop: 0, fx: 'firefly', splash: 0 };
    }
  }
}

function portraitTiles(pose, frame, w, rows, t, mirror, mono, xRatio = 0.52, hop = 0, scaleX = 1, scaleY = 1, shear = 0, sink = 0) {
  // Work in square units. A terminal cell is approximately twice as tall as it is wide.
  const h = rows * 2, baseFoot = h - Math.max(1, h * 0.08);
  const scale = Math.min((w - 1) / pose.width, (baseFoot - 0.5) / pose.height);
  const spriteH = pose.height * scale * scaleY;
  const horizon = h * 0.77;
  const foot = baseFoot - hop + sink * pose.height * scale;
  const clipY = sink > 0 ? horizon + (baseFoot - horizon) * 0.42 : h + 1;
  const middle = w * xRatio;
  const radius = Math.min(w * 0.40, h * 0.42);
  const [sky, disc, water, shadow] = [t.sky, t.disc, t.water, t.shadow].map(number);
  const shadowScale = Math.max(0.45, (1 - hop * 0.14) * scaleX);
  const shadowRx = Math.max(1, pose.width * scale * 0.47 * shadowScale);
  const shadowRy = Math.max(0.7, h * 0.033);
  const discCx = w * 0.49, discCy = h * 0.46, discR2 = radius * radius;
  const invScaleX = 1 / (scale * scaleX), invScaleY = 1 / (scale * scaleY);
  const poseW = pose.width, poseH = pose.height, data = frame.data, paletteRgb = frame.rgb;
  const colors = [0, 0, 0, 0];

  function backdrop(x, y) {
    if (y >= horizon) {
      if (sink > 0) return water;
      const dx = (x - middle) / shadowRx, dy = (y - baseFoot) / shadowRy;
      return dx * dx + dy * dy < 1 ? shadow : water;
    }
    const dx = x - discCx, dy = y - discCy;
    return dx * dx + dy * dy <= discR2 ? disc : sky;
  }

  function sample(x, y) {
    if (y > clipY) return null;
    const row = Math.floor(poseH - (foot - y) * invScaleY);
    if (row < 0 || row >= poseH) return null;
    const lean = (foot - y) * shear;
    const column = Math.floor(poseW * 0.5 + (x - middle - lean) * invScaleX);
    if (column < 0 || column >= poseW) return null;
    const sx = mirror ? poseW - 1 - column : column;
    return paletteRgb[data[row * poseW + sx]];
  }

  const out = new Array(rows);
  for (let cy = 0; cy < rows; cy++) {
    const line = new Array(w);
    const yBase = cy * 2;
    for (let cx = 0; cx < w; cx++) {
      let ink = 0, light = 0, idx = 0;
      for (let qy = 0; qy < 2; qy++) {
        const y = yBase + (qy === 0 ? 0.5 : 1.5);
        for (let qx = 0; qx < 2; qx++) {
          const x = cx + (qx === 0 ? 0.25 : 0.75);
          const bg = backdrop(x, y);
          // Separate foreground coverage from background to keep contours and eyes sharp.
          let fr = 0, fg = 0, fb = 0, fHits = 0;
          for (let sy = -0.25; sy <= 0.25; sy += 0.5) {
            for (let sx = -0.125; sx <= 0.125; sx += 0.25) {
              const pixel = sample(x + sx, y + sy);
              if (pixel !== null) {
                ink++; fHits++;
                const pr = pixel >> 16, pg = (pixel >> 8) & 255, pb = pixel & 255;
                light += 0.21 * pr + 0.72 * pg + 0.07 * pb;
                fr += pr; fg += pg; fb += pb;
              }
            }
          }
          if (fHits >= 2) {
            colors[idx++] = rgb(fr / fHits, fg / fHits, fb / fHits);
          } else if (fHits === 1) {
            // Preserve fine dark contours/eyes on small rails without creating muddy halos.
            const fl = 0.21 * fr + 0.72 * fg + 0.07 * fb;
            const br = bg >> 16, bgc = (bg >> 8) & 255, bb = bg & 255;
            const bl = 0.21 * br + 0.72 * bgc + 0.07 * bb;
            colors[idx++] = fl < bl * 0.7
              ? rgb(fr * 0.55 + br * 0.45, fg * 0.55 + bgc * 0.45, fb * 0.55 + bb * 0.45)
              : bg;
          } else {
            colors[idx++] = bg;
          }
        }
      }
      if (mono) {
        const ch = ink < 2 ? ' ' : ink < 6 ? '·' : '@%#*+=-:.'[Math.min(8, Math.floor(light / ink / 29))];
        line[cx] = { ch, fg: t.text, bg: t.base, bold: ink >= 10 };
      } else {
        line[cx] = quadrantTile(colors);
      }
    }
    out[cy] = line;
  }
  return out;
}

const sixelCache = new Map();
export function renderPortraitSixel(name, tick, cols, rows, cellW, cellH, t, options = {}) {
  const pw = cols * cellW;
  const ph = Math.floor((rows * cellH) / 6) * 6;
  if (pw < 24 || ph < 24) return '';
  const pose = art[name] ?? art.idle;
  const index = Math.abs(tick) % pose.frames.length;
  const mirror = options.mirror ?? (name === 'idle');
  const colPos = Math.round((options.xRatio ?? 0.52) * cols);
  const xRatio = colPos / cols;
  const hop = Math.round((options.hop ?? 0) * 4) / 4;
  const scaleX = Math.round((options.scaleX ?? 1) * 50) / 50;
  const scaleY = Math.round((options.scaleY ?? 1) * 50) / 50;
  const shear = Math.round((options.shear ?? 0) * 50) / 50;
  const sink = Math.round((options.sink ?? 0) * 20) / 20;
  const wave = options.waveTick ?? 0;
  const splash = options.splash ?? 0;
  const fx = options.fx ?? '';
  const fxTick = options.fxTick ?? wave;
  const protocol = options.protocol ?? 'sixel';
  const fxMod = fx === 'fish' ? fxTick % 32 : fx === 'stretch' ? fxTick % 28 : fxTick % 24;
  const key = [protocol, t.label, name, index, pw, ph, mirror ? 1 : 0, colPos, hop, scaleX, scaleY, shear, sink, wave % 24, splash, fx, fxMod].join('/');
  const cached = sixelCache.get(key);
  if (cached !== undefined) return cached;

  const frame = pose.frames[index];
  // 0:sky 1:disc 2:water 3:shadow 4:ripple 5:brand 6:focus 7:warn 8:cloud 9:text 10+:sprite
  const cloudColor = t.label === '奶油' ? number(t.panel) : number(t.disc);
  const paletteRgb = [
    number(t.sky), number(t.disc), number(t.water), number(t.shadow),
    number(t.ripple), number(t.brand), number(t.focus), number(t.warn),
    cloudColor, number(t.text),
    ...frame.rgb.slice(1),
  ];
  const fb = new Uint8Array(pw * ph);
  const horizon = Math.floor(ph * 0.77);
  const discCx = pw * 0.49, discCy = ph * 0.46;
  const discR = Math.min(pw * 0.40, ph * 0.42), discR2 = discR * discR;
  const baseFoot = ph - Math.max(4, ph * 0.08);
  const scale = Math.min((pw - cellW) / pose.width, (baseFoot - 4) / pose.height);
  const hopPx = hop * (cellH * 0.5);
  const sinkPx = sink * pose.height * scale;
  const foot = baseFoot - hopPx + sinkPx;
  const swimClipY = sink > 0 ? Math.floor(horizon + (baseFoot - horizon) * 0.42) : ph;
  const middle = pw * xRatio;
  const spriteW = pose.width * scale * scaleX;
  const spriteH = pose.height * scale * scaleY;
  const top = foot - spriteH;
  const shadowScale = Math.max(0.45, (1 - hop * 0.14) * scaleX);
  const shadowRx = Math.max(4, pose.width * scale * 0.47 * shadowScale);
  const shadowRy = Math.max(2, ph * 0.033);
  const invScaleX = 1 / (scale * scaleX), invScaleY = 1 / (scale * scaleY);
  const poseW = pose.width, poseH = pose.height, data = frame.data;

  const plot = (x, y, ci) => {
    if (x >= 0 && x < pw && y >= 0 && y < ph) fb[y * pw + x] = ci;
  };
  const drawLine = (x0, y0, x1, y1, ci, thick = 1) => {
    let dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
    let dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
    let err = dx + dy, x = Math.round(x0), y = Math.round(y0);
    const tx = Math.round(x1), ty = Math.round(y1);
    for (let step = 0; step < pw + ph; step++) {
      plot(x, y, ci);
      if (thick > 1) { plot(x + 1, y, ci); plot(x, y + 1, ci); }
      if (x === tx && y === ty) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x += sx; }
      if (e2 <= dx) { err += dx; y += sy; }
    }
  };
  const drawBitmap = (cx, cy, rows, ci, mult = 1, flipX = false) => {
    const rh = rows.length, rw = rows[0].length;
    const ox = Math.round(cx - (rw * mult) / 2), oy = Math.round(cy - (rh * mult) / 2);
    for (let ry = 0; ry < rh; ry++) {
      for (let rx = 0; rx < rw; rx++) {
        if (rows[ry][flipX ? rw - 1 - rx : rx] !== '1') continue;
        for (let my = 0; my < mult; my++)
          for (let mx = 0; mx < mult; mx++)
            plot(ox + rx * mult + mx, oy + ry * mult + my, ci);
      }
    }
  };
  const fillEllipse = (cx, cy, rx, ry, ci, onlyOn = -1) => {
    const y0 = Math.max(0, Math.floor(cy - ry)), y1 = Math.min(ph - 1, Math.ceil(cy + ry));
    for (let y = y0; y <= y1; y++) {
      const dy = (y - cy) / ry;
      const rem = 1 - dy * dy;
      if (rem <= 0) continue;
      const span = Math.sqrt(rem) * rx;
      const x0 = Math.max(0, Math.floor(cx - span)), x1 = Math.min(pw - 1, Math.ceil(cx + span));
      const row = y * pw;
      if (onlyOn < 0) fb.fill(ci, row + x0, row + x1 + 1);
      else for (let x = x0; x <= x1; x++) if (fb[row + x] === onlyOn) fb[row + x] = ci;
    }
  };
  const drawCircleOutline = (cx, cy, r, ci) => {
    for (let deg = 0; deg < 360; deg += 15) {
      const rad = deg * Math.PI / 180;
      plot(Math.round(cx + Math.cos(rad) * r), Math.round(cy + Math.sin(rad) * r), ci);
    }
  };
  const drawStar = (cx, cy, r, ci) => {
    for (let d = -r; d <= r; d++) {
      plot(cx + d, cy, ci);
      plot(cx, cy + d, ci);
    }
    if (r >= 3) {
      plot(cx - 1, cy - 1, ci); plot(cx + 1, cy - 1, ci);
      plot(cx - 1, cy + 1, ci); plot(cx + 1, cy + 1, ci);
    }
  };
  const drawHeart = (cx, cy, ci) => {
    const rows = ['01010', '11111', '11111', '01110', '00100'];
    for (let ry = 0; ry < 5; ry++)
      for (let rx = 0; rx < 5; rx++)
        if (rows[ry][rx] === '1') plot(cx + rx - 2, cy + ry - 2, ci);
  };

  // 1. Backdrop (sky, moon/sun disc, pond, dynamic shadow)
  for (let y = 0; y < ph; y++) {
    const row = y * pw;
    if (y >= horizon) {
      if (sink > 0) {
        fb.fill(2, row, row + pw);
      } else {
        const dy = (y - baseFoot) / shadowRy;
        const dy2 = dy * dy;
        if (dy2 < 1) {
          const span = Math.sqrt(1 - dy2) * shadowRx;
          const s0 = Math.max(0, Math.floor(middle - span));
          const s1 = Math.min(pw, Math.ceil(middle + span));
          fb.fill(2, row, row + pw);
          fb.fill(3, row + s0, row + s1);
        } else {
          fb.fill(2, row, row + pw);
        }
      }
    } else {
      const dy = y - discCy;
      const rem = discR2 - dy * dy;
      if (rem > 0) {
        const span = Math.sqrt(rem);
        const d0 = Math.max(0, Math.floor(discCx - span));
        const d1 = Math.min(pw, Math.ceil(discCx + span));
        fb.fill(1, row + d0, row + d1);
      }
    }
  }

  // 2. Twinkling night stars (ink theme)
  if (t.label !== '奶油') {
    const stars = [[0.11, 0.12], [0.87, 0.15], [0.22, 0.30], [0.82, 0.32]];
    for (let i = 0; i < stars.length; i++) {
      const sx = Math.round(pw * stars[i][0]), sy = Math.round(ph * stars[i][1]);
      if (sy < horizon - 4 && fb[sy * pw + sx] === 0) {
        const phase = (fxTick + i * 5) % 16;
        if (phase < 3) drawStar(sx, sy, 2, 5);
        else if (phase < 10) plot(sx, sy, 4);
      }
    }
  }

  // 3. Water shimmer reflection beneath the moon/sun disc + drifting pond ripples
  for (let s = 0; s < 3; s++) {
    const sy = Math.min(ph - 2, horizon + Math.round((ph - horizon) * (0.18 + s * 0.28)));
    const half = Math.max(4, Math.round(discR * (0.34 - s * 0.08)));
    const shift = Math.round(Math.sin(wave * 0.6 + s * 1.9) * 4);
    for (let dx = -half; dx <= half; dx++) {
      if (((dx + wave + s * 3) & 7) < 5) {
        const x = Math.round(discCx + shift + dx);
        if (x >= 0 && x < pw && fb[sy * pw + x] === 2) fb[sy * pw + x] = 4;
      }
    }
  }
  const bands = [[0.06, 0.82, 1], [0.54, 0.89, -1], [0.74, 0.95, 1]];
  const ripLen = Math.max(10, Math.round(pw * 0.09));
  for (let b = 0; b < bands.length; b++) {
    const [base, level, dir] = bands[b];
    const ry = Math.min(ph - 2, Math.floor(ph * level));
    const drift = ((wave * dir + b * 4) % 12 + 12) % 12 * 0.014;
    const rx0 = Math.max(2, Math.min(pw - ripLen - 2, Math.floor(pw * (base + drift))));
    for (let dx = 0; dx < ripLen; dx++) {
      const wy = ry + (Math.sin(dx * 0.35 + wave * 0.7) > 0.3 ? 1 : 0);
      const idx = wy * pw + rx0 + dx;
      if (fb[idx] === 2) fb[idx] = 4;
    }
  }

  // 4. Landing splash rings around Naiwa's feet
  if (splash > 0) {
    const sy = Math.min(ph - 3, Math.floor(baseFoot));
    const rx = shadowRx * (1.1 + (3 - splash) * 0.26);
    const ry = shadowRy * 1.45;
    for (let deg = 0; deg < 360; deg += 10) {
      const rad = deg * Math.PI / 180;
      const sx = Math.round(middle + Math.cos(rad) * rx);
      const py = Math.round(sy + Math.sin(rad) * ry);
      if (sx >= 0 && sx < pw && py >= horizon && py < ph && fb[py * pw + sx] === 2) fb[py * pw + sx] = 6;
    }
  }

  // 5. Draw crisp 144px 3D frog sprite with subtle squash/stretch, lean shear, and optional swim clipping
  const y0 = Math.max(0, Math.floor(top)), y1 = Math.min(swimClipY, Math.ceil(foot));
  const halfSpan = spriteW * 0.5 + Math.abs(shear) * spriteH + 2;
  const x0 = Math.max(0, Math.floor(middle - halfSpan)), x1 = Math.min(pw, Math.ceil(middle + halfSpan));
  for (let y = y0; y < y1; y++) {
    const sy = Math.floor(poseH - (foot - y) * invScaleY);
    if (sy < 0 || sy >= poseH) continue;
    const lean = (foot - y) * shear;
    const srcRow = sy * poseW;
    const dstRow = y * pw;
    for (let x = x0; x < x1; x++) {
      const col = Math.floor(poseW * 0.5 + (x - middle - lean) * invScaleX);
      if (col < 0 || col >= poseW) continue;
      const sx = mirror ? poseW - 1 - col : col;
      const p = data[srcRow + sx];
      if (p) fb[dstRow + x] = 9 + p;
    }
  }

  // 6. Tasteful minimal atmospheric FX (swim waterline, tickle hearts, celebrate stars, fireflies)
  const headY = Math.max(6, Math.floor(top));
  const headCenterX = Math.round(middle + spriteH * 0.85 * shear);
  if (fx === 'swim') {
    const halfW = Math.round(spriteW * 0.54);
    for (let dx = -halfW; dx <= halfW; dx++) {
      const wx = Math.round(middle + dx);
      const wy = swimClipY + Math.round(Math.sin(dx * 0.25 + fxTick * 0.6) * 1.2);
      plot(wx, wy, 4);
      plot(wx, wy + 1, 6);
    }
  } else if (fx === 'alert') {
    const bob = Math.round(Math.sin(fxTick * 0.7) * 2);
    const ax = headCenterX;
    const ay = Math.max(8, headY - 6 + bob);
    for (let dy = -6; dy <= -1; dy++) {
      plot(ax, ay + dy, 7); plot(ax + 1, ay + dy, 7);
    }
    plot(ax, ay + 2, 7); plot(ax + 1, ay + 2, 7);
    plot(ax, ay + 3, 7); plot(ax + 1, ay + 3, 7);
  } else if (fx === 'tickle') {
    for (let i = 0; i < 4; i++) {
      const drift = ((fxTick + i * 5) % 20) / 20;
      const sx = Math.max(5, Math.min(pw - 6, Math.round(middle + Math.sin(fxTick * 0.35 + i * 1.7) * (pw * 0.24))));
      const sy = Math.max(5, Math.min(horizon - 6, Math.round(headY + 14 - drift * ph * 0.35)));
      if (i % 2 === 0) drawHeart(sx, sy, i === 0 ? 7 : 5);
      else drawStar(sx, sy, 2, 6);
    }
  } else if (fx === 'happy') {
    for (let i = 0; i < 5; i++) {
      const angle = fxTick * 0.42 + i * 1.26;
      const sx = Math.max(4, Math.min(pw - 5, Math.round(middle + Math.cos(angle) * (pw * (0.22 + (i % 2) * 0.07)))));
      const sy = Math.max(4, Math.min(horizon - 5, Math.round(ph * 0.12 + ((Math.sin(angle) + 1) * 0.5) * ph * 0.44)));
      drawStar(sx, sy, (fxTick + i) % 3 === 0 ? 3 : 2, [5, 6, 7][i % 3]);
    }
  } else if (fx === 'firefly' && t.label !== '奶油') {
    for (let i = 0; i < 2; i++) {
      const p = i * 2.4;
      const sx = Math.max(4, Math.min(pw - 5, Math.round(pw * (0.14 + 0.72 * ((Math.sin(fxTick * 0.22 + p) + 1) / 2)))));
      const sy = Math.max(4, Math.min(horizon - 4, Math.round(ph * 0.16 + ((Math.cos(fxTick * 0.28 + p) + 1) * 0.5) * ph * 0.38)));
      drawStar(sx, sy, (fxTick + i) % 6 < 3 ? 2 : 1, i ? 6 : 5);
    }
  }

  const encoded = encodeGraphics(fb, pw, ph, paletteRgb, protocol, cols, rows, options.imageId ?? 1);
  if (sixelCache.size >= 160) sixelCache.clear();
  sixelCache.set(key, encoded);
  return encoded;
}

export const graphicsQuery = '\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\\x1b[c\x1b[16t';
export const sixelQuery = graphicsQuery;

export class GraphicsProbe {
  constructor(onUpdate, env = process.env) {
    this.onUpdate = onUpdate;
    this.protocol = detectGraphicsProtocol(env);
    this.cellW = 9;
    this.cellH = 19;
    this.mode = null;
    this.buf = '';
  }

  get supported() { return Boolean(this.protocol); }

  consume(ch, key = {}) {
    const seq = key.sequence ?? '';
    if (!this.mode) {
      if (seq.startsWith('\x1b_G')) {
        if (seq.endsWith('\x1b\\')) { this.parseKitty(seq.slice(3, -2)); return true; }
        this.mode = 'kitty'; this.buf = seq.slice(3); return true;
      }
      if (seq === '\x1b_') { this.mode = 'kitty'; this.buf = ''; return true; }
      if (seq === '\x1b[?') { this.mode = 'da1'; this.buf = ''; return true; }
      if (/^\x1b\[6;\d+/.test(seq)) {
        if (seq.endsWith('t')) { this.parseCell(seq.slice(2, -1)); return true; }
        this.mode = 'cell'; this.buf = seq.slice(2); return true;
      }
      return false;
    }
    this.buf += ch ?? seq;
    if (this.buf.length > 64) { this.mode = null; return true; }
    if (this.mode === 'kitty') {
      if (this.buf.endsWith('\x1b\\') || seq === '\\' || ch === '\\') {
        const raw = this.buf.replace(/\x1b?\\$/, '').replace(/^G/, '');
        this.mode = null;
        this.parseKitty(raw);
      }
      return true;
    }
    if (this.mode === 'da1') {
      if (seq === 'c' || ch === 'c') {
        const parts = this.buf.slice(0, -1).split(';');
        this.mode = null;
        if (parts.includes('4') && !this.protocol) {
          this.protocol = 'sixel';
          this.onUpdate?.();
        }
      }
      return true;
    }
    if (this.mode === 'cell') {
      if (seq === 't' || ch === 't') {
        const raw = this.buf.slice(0, -1);
        this.mode = null;
        this.parseCell(raw);
      }
      return true;
    }
    return false;
  }

  parseKitty(raw) {
    if (/;OK\b/.test(raw) && this.protocol !== 'kitty') {
      this.protocol = 'kitty';
      this.onUpdate?.();
    }
  }

  parseCell(raw) {
    const [, h, w] = raw.split(';').map(Number);
    if (h >= 8 && h <= 64 && w >= 4 && w <= 32 && (h !== this.cellH || w !== this.cellW)) {
      this.cellH = h;
      this.cellW = w;
      this.onUpdate?.();
    }
  }
}
export const SixelProbe = GraphicsProbe;

const stages = new Map();
export function drawPortrait(c, name, tick, x, y, columns, rows, depth, options = {}) {
  if (columns < 4 || rows < 2) return;
  const pose = art[name] ?? art.idle;
  const index = Math.abs(tick) % pose.frames.length, mono = depth <= 1;
  const mirror = options.mirror ?? (name === 'idle');
  const colPos = Math.round((options.xRatio ?? 0.52) * columns);
  const xRatio = colPos / columns;
  const hop = Math.round((options.hop ?? 0) * 4) / 4;
  const scaleX = Math.round((options.scaleX ?? 1) * 25) / 25;
  const scaleY = Math.round((options.scaleY ?? 1) * 25) / 25;
  const shear = Math.round((options.shear ?? 0) * 25) / 25;
  const sink = Math.round((options.sink ?? 0) * 20) / 20;
  const key = [c.theme.label, name, index, columns, rows, mono, mirror ? 1 : 0, colPos, hop, scaleX, scaleY, shear, sink].join('/');
  let tiles = stages.get(key);
  if (!tiles) {
    tiles = portraitTiles(pose, pose.frames[index], columns, rows, c.theme, mirror, mono, xRatio, hop, scaleX, scaleY, shear, sink);
    if (stages.size >= 400) stages.clear();
    stages.set(key, tiles);
  }
  for (let i = 0; i < tiles.length; i++) {
    const row = c.grid[y + i];
    if (!row) continue;
    const line = tiles[i];
    for (let j = 0; j < line.length; j++) if (row[x + j]) row[x + j] = line[j];
  }
  if (!mono && rows >= 7) {
    const wave = options.waveTick ?? 0;
    const waterHex = c.theme.water.toUpperCase();
    const bands = [
      [0.08, 0.81, 1],
      [0.52, 0.88, -1],
      [0.76, 0.94, 1],
    ];
    for (let b = 0; b < bands.length; b++) {
      const [base, level, dir] = bands[b];
      const row = y + Math.floor(rows * level);
      const drift = wave ? ((wave * dir + b * 5) % 12 + 12) % 12 * 0.015 : 0;
      const start = x + Math.floor(columns * Math.min(0.88, Math.max(0.03, base + drift)));
      const glyph = wave && ((wave + b) % 4 < 2) ? '～' : '─';
      for (let j = 0; j < 3; j++) {
        const cell = c.grid[row]?.[start + j];
        if (cell?.ch === ' ' && cell.bg.toUpperCase() === waterHex) {
          c.text(start + j, row, j === 1 ? glyph : '─', c.theme.ripple);
        }
      }
    }
    if (options.splash > 0) {
      const footRow = y + Math.min(rows - 1, Math.floor(rows * 0.91));
      const spread = 2 + (3 - options.splash);
      for (const [dx, ch] of [[-spread, '╰'], [spread, '╯']]) {
        const sx = x + colPos + dx;
        const cell = c.grid[footRow]?.[sx];
        if (cell?.ch === ' ' && cell.bg.toUpperCase() === waterHex) c.text(sx, footRow, ch, c.theme.focus);
      }
    }
    // Twinkling stars + pose-specific Unicode animation details
    const fx = options.fx ?? '';
    const fxTick = options.fxTick ?? wave;
    const skyHex = c.theme.sky.toUpperCase();
    const putSky = (sx, sy, ch, fg, bold = false) => {
      if (sx < x + 1 || sx >= x + columns - 1 || sy < y + 1 || sy >= y + rows - 1) return;
      const cell = c.grid[sy]?.[sx];
      if (cell?.ch === ' ' && (cell.bg.toUpperCase() === skyHex || cell.bg.toUpperCase() === c.theme.disc.toUpperCase())) {
        c.text(sx, sy, ch, fg, { bold });
      }
    };
    if (c.theme.label !== '奶油' && columns >= 16) {
      const starPos = [[0.10, 0.15], [0.88, 0.18]];
      for (let i = 0; i < starPos.length; i++) {
        const phase = (fxTick + i * 5) % 12;
        if (phase < 6) putSky(x + Math.floor(columns * starPos[i][0]), y + Math.floor(rows * starPos[i][1]), phase < 2 ? '✦' : '·', c.theme.brand);
      }
    }
    if (fx === 'swim' && columns >= 14) {
      const swimRow = y + Math.min(rows - 1, Math.floor(rows * 0.84));
      const back = mirror ? -1 : 1;
      for (let b = 0; b < 2; b++) {
        const sx = x + colPos + back * (Math.max(3, Math.floor(columns * 0.20)) + ((fxTick + b * 3) % 4));
        const cell = c.grid[swimRow]?.[sx];
        if (cell?.ch === ' ' && cell.bg.toUpperCase() === waterHex) c.text(sx, swimRow, b ? '°' : '○', c.theme.focus);
      }
    } else if (fx === 'alert') {
      const bob = fxTick % 6 < 3 ? 0 : 1;
      putSky(x + colPos, y + Math.max(1, Math.floor(rows * 0.14) + bob), '!', c.theme.warn, true);
      if (fxTick % 6 < 3) {
        putSky(x + colPos - 2, y + Math.max(1, Math.floor(rows * 0.16)), '✦', c.theme.brand);
        putSky(x + colPos + 2, y + Math.max(1, Math.floor(rows * 0.16)), '✦', c.theme.brand);
      }
    } else if (fx === 'tickle') {
      const syms = ['♥', '♪', '✦', '♥'];
      for (let i = 0; i < 4; i++) {
        const angle = fxTick * 0.45 + i * 1.57;
        const sx = x + Math.round(colPos + Math.cos(angle) * (columns * 0.26));
        const sy = y + 1 + Math.floor(((Math.sin(angle) + 1) * 0.5) * Math.max(1, rows * 0.52));
        putSky(sx, sy, syms[i], i % 2 ? c.theme.focus : c.theme.warn, true);
      }
    } else if (fx === 'happy') {
      const syms = ['✦', '✧', '★', '♪'];
      for (let i = 0; i < 4; i++) {
        const angle = fxTick * 0.45 + i * 1.57;
        const sx = x + Math.round(colPos + Math.cos(angle) * (columns * 0.26));
        const sy = y + 1 + Math.floor(((Math.sin(angle) + 1) * 0.5) * Math.max(1, rows * 0.52));
        putSky(sx, sy, syms[i], i % 2 ? c.theme.focus : c.theme.brand, true);
      }
    } else if (fx === 'firefly' && c.theme.label !== '奶油' && columns >= 18) {
      for (let i = 0; i < 2; i++) {
        const p = i * 2.4;
        const sx = x + Math.round(columns * (0.12 + 0.76 * ((Math.sin(fxTick * 0.09 + p) + 1) / 2)));
        const sy = y + 1 + Math.floor((Math.cos(fxTick * 0.12 + p) + 1) * Math.max(1, rows * 0.25));
        putSky(sx, sy, (fxTick + i * 3) % 8 < 4 ? '·' : '✦', i ? c.theme.focus : c.theme.brand);
      }
    }
  }
}
