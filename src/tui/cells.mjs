import stringWidth from 'string-width';

export const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const sizes = new Map();

function isAscii(text) {
  if (typeof text !== 'string') return false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x20 || c > 0x7e) return false;
  }
  return true;
}

function isAsciiLines(text) {
  if (typeof text !== 'string') return false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if ((c < 0x20 || c > 0x7e) && c !== 10) return false;
  }
  return true;
}

export function width(text) {
  if (typeof text === 'string' && isAscii(text)) return text.length;
  return stringWidth(text);
}

export function glyphWidth(glyph) {
  if (glyph.length === 1) {
    const c = glyph.charCodeAt(0);
    if (c >= 0x20 && c <= 0x7e) return 1;
  }
  if (sizes.has(glyph)) return sizes.get(glyph);
  const n = stringWidth(glyph);
  if (sizes.size >= 4096) sizes.clear();
  sizes.set(glyph, n);
  return n;
}

export function clip(text, columns) {
  if (columns <= 0) return '';
  if (typeof text !== 'string') return text ?? '';
  if (isAscii(text)) return text.length <= columns ? text : text.slice(0, columns - 1) + '…';
  if (stringWidth(text) <= columns) return text;
  let result = '', used = 0;
  for (const { segment } of segmenter.segment(text)) {
    used += glyphWidth(segment);
    if (used > columns - 1) break;
    result += segment;
  }
  return result + '…';
}

// start/end are UTF-16 offsets suitable for String.slice; widths are terminal cells.
export function linesOf(text, columns) {
  columns = Math.max(2, columns);
  const rows = [];
  if (isAsciiLines(text)) {
    let start = 0;
    const len = text.length;
    for (let i = 0; i < len; i++) {
      if (text.charCodeAt(i) === 10) {
        rows.push({ text: text.slice(start, i), start, end: i, width: i - start });
        start = i + 1;
      } else if (i - start === columns) {
        rows.push({ text: text.slice(start, i), start, end: i, width: columns });
        start = i;
      }
    }
    rows.push({ text: text.slice(start), start, end: len, width: len - start });
    return rows;
  }
  let start = 0, used = 0;
  for (const { segment, index } of segmenter.segment(text)) {
    if (segment === '\n') {
      rows.push({ text: text.slice(start, index), start, end: index, width: used });
      start = index + 1;
      used = 0;
      continue;
    }
    const size = glyphWidth(segment);
    if (used && used + size > columns) {
      rows.push({ text: text.slice(start, index), start, end: index, width: used });
      start = index;
      used = 0;
    }
    used += size;
  }
  rows.push({ text: text.slice(start), start, end: text.length, width: used });
  return rows;
}

export function editorLayout(text, caret, columns) {
  const rows = linesOf(text, columns);
  const last = rows.at(-1);
  if (last.width >= columns) rows.push({ text: '', start: text.length, end: text.length, width: 0 });
  const row = Math.max(0, rows.findLastIndex(line => line.start <= caret));
  return { rows, row, col: width(text.slice(rows[row].start, caret)) };
}

export const themes = {
  ink: {
    label: '夜墨', base: '#141D19', panel: '#1E2B24', side: '#19251F', layer: '#334B3A',
    border: '#526454', brand: '#F1D184', focus: '#C0DDA8', text: '#F5F0DB', sub: '#C0CBBA', idle: '#9EAF9C',
    good: '#A6DAA7', warn: '#F2BC80', error: '#FFA69A', button: '#242A1D', added: '#24392C', removed: '#3D2B29',
    sky: '#283E34', disc: '#4D6246', water: '#314C40', ripple: '#5B7560', shadow: '#1C322A',
  },
  cream: {
    label: '奶油', base: '#F8F5E9', panel: '#FFFDF4', side: '#EEEEDD', layer: '#DCE9CD',
    border: '#B4C0A8', brand: '#805B17', focus: '#34583D', text: '#29382C', sub: '#4F604E', idle: '#596A57',
    good: '#326040', warn: '#88521C', error: '#A64237', button: '#FFFDF4', added: '#E5EFDC', removed: '#F6E4DB',
    sky: '#DFE9D6', disc: '#FAF0C7', water: '#CCDCC4', ripple: '#A5BBA3', shadow: '#9FB394',
  },
};

const ansi16 = ['000000', '800000', '008000', '808000', '000080', '800080', '008080', 'c0c0c0',
  '808080', 'ff0000', '00ff00', 'ffff00', '0000ff', 'ff00ff', '00ffff', 'ffffff'];
const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const basic = ansi16.map(hex => rgb('#' + hex));
const extended = [...basic];
for (const r of [0, 95, 135, 175, 215, 255])
  for (const g of [0, 95, 135, 175, 215, 255])
    for (const b of [0, 95, 135, 175, 215, 255]) extended.push([r, g, b]);
for (let i = 8; i <= 238; i += 10) extended.push([i, i, i]);

function nearest(rgbValue, table, start) {
  let best = start, distance = Infinity;
  for (let i = start; i < table.length; i++) {
    const d = table[i].reduce((sum, v, k) => sum + (v - rgbValue[k]) ** 2, 0);
    if (d < distance) { best = i; distance = d; }
  }
  return best;
}

const colorCaches = {
  24: [new Map(), new Map()],
  8: [new Map(), new Map()],
  4: [new Map(), new Map()],
};

function colorTable(depth, background) {
  const bucket = depth >= 24 ? 24 : depth >= 8 ? 8 : 4;
  return colorCaches[bucket][background ? 1 : 0];
}

function color(hex, depth, background) {
  const table = colorTable(depth, background);
  let result = table.get(hex);
  if (result !== undefined) return result;
  const value = rgb(hex), base = background ? 48 : 38;
  if (depth >= 24) result = base + ';2;' + value[0] + ';' + value[1] + ';' + value[2];
  else if (depth >= 8) result = base + ';5;' + nearest(value, extended, 16);
  else {
    const i = nearest(value, basic, 0);
    result = String((background ? 40 : 30) + (i >= 8 ? 60 : 0) + i % 8);
  }
  if (table.size >= 8192) table.clear();
  table.set(hex, result);
  return result;
}

export class Canvas {
  constructor(cols, rows, theme) {
    this.cols = cols;
    this.rows = rows;
    this.theme = theme;
    const blank = { ch: ' ', fg: theme.text, bg: theme.base, bold: false };
    this.grid = Array.from({ length: rows }, () => Array(cols).fill(blank));
  }

  fill(x, y, w, h, bg) {
    const blank = { ch: ' ', fg: this.theme.text, bg, bold: false };
    const x0 = Math.max(0, x), x1 = Math.min(this.cols, x + w);
    for (let i = Math.max(0, y), endY = Math.min(this.rows, y + h); i < endY; i++)
      this.grid[i].fill(blank, x0, x1);
  }

  text(x, y, text, fg = this.theme.text, { bold = false, bg, limit = this.cols - x } = {}) {
    const row = this.grid[y];
    if (!row || x < 0 || limit <= 0 || !text) return;
    const end = Math.min(this.cols, x + limit);
    if (isAscii(text)) {
      const count = Math.min(text.length, end - x);
      for (let i = 0; i < count; i++, x++) {
        row[x] = { ch: text[i], fg, bg: bg ?? row[x].bg, bold };
      }
      return;
    }
    for (const { segment } of segmenter.segment(text)) {
      const n = glyphWidth(segment);
      if (!n) continue;
      if (x + n > end) break;
      const cell = { ch: segment, fg, bg: bg ?? row[x].bg, bold };
      row[x++] = cell;
      for (let j = 1; j < n; j++) row[x++] = { ...cell, ch: '' };
    }
  }

  ansi(depth) {
    if (depth <= 1) {
      return this.grid.map(row => {
        let out = '', prevBold = null;
        for (let i = 0; i < row.length; i++) {
          const cell = row[i];
          if (!cell.ch) continue;
          if (cell.bold !== prevBold) {
            out += cell.bold ? '\x1b[1m' : '\x1b[0m';
            prevBold = cell.bold;
          }
          out += cell.ch;
        }
        return out;
      });
    }
    const fgTable = colorTable(depth, false);
    const bgTable = colorTable(depth, true);
    return this.grid.map(row => {
      let out = '', prevFg, prevBg, prevBold = false, started = false;
      for (let i = 0; i < row.length; i++) {
        const cell = row[i];
        if (!cell.ch) continue;
        const fg = cell.fg, bg = cell.bg, bold = cell.bold;
        if (!started || prevFg !== fg || prevBg !== bg || prevBold !== bold) {
          if (!started || (prevBold && !bold)) {
            const fgCode = fgTable.get(fg) ?? color(fg, depth, false);
            const bgCode = bgTable.get(bg) ?? color(bg, depth, true);
            out += '\x1b[0;' + (bold ? '1;' : '') + fgCode + ';' + bgCode + 'm';
            started = true;
          } else {
            let seq = '\x1b[';
            let needSep = false;
            if (bold && !prevBold) { seq += '1'; needSep = true; }
            if (fg !== prevFg) {
              if (needSep) seq += ';';
              seq += fgTable.get(fg) ?? color(fg, depth, false);
              needSep = true;
            }
            if (bg !== prevBg) {
              if (needSep) seq += ';';
              seq += bgTable.get(bg) ?? color(bg, depth, true);
            }
            out += seq + 'm';
          }
          prevFg = fg; prevBg = bg; prevBold = bold;
        }
        out += cell.ch;
      }
      return out;
    });
  }
}
