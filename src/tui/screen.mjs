import { basename } from 'node:path';
import { locationLabel, outside } from '../files.mjs';
import { plain } from '../terminal.mjs';
import { Canvas, clip, editorLayout, linesOf, segmenter, themes, width } from './cells.mjs';
import { actionMotion, drawMark, drawPortrait, markWidth, renderPortraitSixel } from './portrait.mjs';
import { drawFilm, renderFilmSixel } from './film.mjs';

export const starters = [
  { icon: '▤', title: '梳理项目', detail: '定位入口和主要模块', task: '阅读项目说明和入口文件，梳理主要模块及其关系。' },
  { icon: '±', title: '检查改动', detail: '审阅工作区里的改动', task: '审阅当前工作区的改动，列出可能的问题和相关文件。' },
  { icon: '▷', title: '运行测试', detail: '找到并运行相关检查', task: '找到这个项目的测试入口，运行一项相关测试并报告结果。' },
];

const states = {
  starting: ['正在连接', 'idle', 'stroll'], idle: ['待命', 'good', 'idleCycle'],
  switching: ['切换中', 'brand', 'stroll'],
  preparing: ['准备中', 'brand', 'thinking'], thinking: ['思考中', 'brand', 'thinking'], tool: ['执行工具', 'brand', 'tool'],
  approval: ['等待授权', 'warn', 'alert'], question: ['等待回答', 'warn', 'alert'],
  secret: ['输入密钥', 'warn', 'alert'],
  directory: ['选择目录', 'brand', 'stroll'],
  reviewing: ['整理差异', 'brand', 'thinking'],
  stopping: ['正在停止', 'warn', 'alert'], stopped: ['本轮已停止', 'sub', 'stroll'],
  done: ['本轮完成', 'good', 'done'], error: ['需要检查', 'error', 'alert'],
};
const railIdleActivities = ['tea', 'fish', 'sing', 'stretch', 'sleep', 'roll', 'swim'];

const requestLabels = {
  approval: { title: '授权请求', input: '操作授权' },
  question: { title: '需要你回答', input: '你的回答' },
  secret: { title: '配置服务密钥', input: '隐藏输入' },
  directory: { title: '切换工作目录', input: '目录路径' },
};

const keymap = [
  ['Enter', '发送任务，运行中按提交顺序排队'], ['Esc / /stop', '停止当前回合，保留会话和排队任务'],
  ['/', '在输入区打开可搜索的分类命令菜单（支持按分类名筛选）'],
  ['Tab / ↑ ↓', '补全命令、移动选项或选择起点'], ['Ctrl+J', '在输入区换行'],
  ['↑ / ↓', '移动多行光标，或调出历史任务'], ['PgUp / PgDn · 滚轮', '滚动记录或长问题，End 回到最新'],
  ['F2 / /theme', '切换夜墨和奶油外观'], ['F3 / /film zoom', '等待结果时放大或缩小像素短片'], ['F4 / /tools', '展开或收起工具输出'],
  ['F5 / /film', '等待时切到下一部短片'],
  ['F6 / /pet', '打开独立终端奶蛙桌宠（/pet web 浏览器，/pet off 关闭）'],
  ['/pose', '切换左侧奶蛙 3D 动作（钓鱼、喝茶、听歌、伸懒腰、打盹、打滚等）'],
  ['/hd · /sound', '切换高清图像协议（Sixel/Kitty/iTerm2）与完成提示音开关'],
  ['/model · /key', '切换 DeepSeek / OpenAI 模型，或在线重新配置 API 密钥'],
  ['/copy · /diff', '复制最新答复到剪贴板，或查看本轮及轮前文件差异'],
  ['/resume · /new', '按名称或 ID 切换会话、新建或 /rename 命名会话'],
  ['/cd · /pwd · @', '切换目录、查看路径，或 @ 引用并预览项目文件'],
  ['/plan · /goal', '进入/退出计划模式，设置目标、/compact 压缩、/permission 权限'],
  ['/commands', '创建或重新加载自定义 Markdown 命令'], ['/status', '查看模型、高清协议、目录和会话 ID'],
  ['Esc / F1', '关闭帮助'], ['/exit / Ctrl+C', '退出工作台'],
];

const blankTranscriptRow = { text: '', tone: 'text', indent: 0 };

export function appendItemRows(rows, item, columns, expanded) {
  function line(text, tone, indent = 0, bold = false, code = false) {
    for (const part of linesOf(text.replaceAll('\t', '    '), columns - indent))
      rows.push({ text: part.text, tone, indent, bold, code });
  }
  if (item.kind === 'tool') {
    const [mark, tone, status] = item.pending ? ['›', 'brand', '执行中'] :
      item.failed ? ['×', 'error', '失败'] : ['●', 'good', '完成'];
    line(mark + ' ' + item.name + ' · ' + status, tone, 0, true);
    if (item.target) line(item.target, 'sub', 2);
    if ((expanded || item.failed) && item.output) line(item.output, item.failed ? 'error' : 'sub', 2, false, true);
  } else if (item.kind === 'note' || item.kind === 'error') {
    line(item.text, item.kind === 'error' ? 'error' : 'sub');
  } else {
    rows.push({ text: item.kind === 'user' ? '你' : '奶蛙', tone: item.kind === 'user' ? 'focus' : 'brand', bold: true, time: item.time });
    let code = false;
    for (const part of item.text.split('\n')) {
      if (part.trimStart().startsWith('~~~') || part.trimStart().startsWith('```')) {
        code = !code;
        if (code) line(part.trim().slice(3).trim() || '代码', 'sub', 2, true, true);
      } else line(part, 'text', 2, false, code);
    }
  }
}

export function transcriptRows(items, columns, expanded) {
  const rows = [];
  for (let i = 0; i < items.length; i++) {
    if (i > 0) rows.push(blankTranscriptRow);
    appendItemRows(rows, items[i], columns, expanded);
  }
  return rows;
}

const helpRowCache = new Map();
function cachedHelpRows(w) {
  let rows = helpRowCache.get(w);
  if (!rows) {
    rows = keymap.flatMap(([key, meaning]) => linesOf(key.padEnd(17) + meaning, w).map(r => ({ text: r.text })));
    if (helpRowCache.size >= 32) helpRowCache.clear();
    helpRowCache.set(w, rows);
  }
  return rows;
}

function viewport(canvas, rows, x, y, w, h, scroll, bottom) {
  const t = canvas.theme, max = Math.max(0, rows.length - h);
  const offset = Math.min(Math.max(0, scroll), max);
  const first = bottom ? max - offset : offset;
  for (const [i, line] of rows.slice(first, first + h).entries()) {
    const indent = line.indent ?? 0;
    if (line.surface) canvas.fill(x, y + i, w, 1, t[line.surface]);
    if (line.code) {
      canvas.fill(x + 1, y + i, w - 1, 1, t.panel);
      canvas.text(x, y + i, '│', t.border);
    }
    canvas.text(x + indent, y + i, line.text, t[line.tone || 'text'], { bold: line.bold, limit: w - indent });
    if (line.time) {
      const offset = width(line.text) + 2;
      canvas.text(x + offset, y + i, line.time, t.idle, { limit: w - offset });
    }
  }
  return max;
}

function pathTail(value, columns) {
  const text = plain(value);
  if (width(text) <= columns) return text;
  let tail = '', size = 1;
  for (const glyph of [...segmenter.segment(text)].reverse()) {
    size += width(glyph.segment);
    if (size > columns) break;
    tail = glyph.segment + tail;
  }
  return '…' + tail;
}

// The 3:2 films occupy about three columns per row of double-height terminal cells.
const filmColumnsPerRow = 3;

function stackedFilmRows(columns, rows, cinema, logRows) {
  const fitted = Math.ceil(columns / filmColumnsPerRow);
  return Math.min(rows - logRows, fitted, cinema ? rows : Math.ceil(rows * 0.6));
}

function rail(c, s, x, y, w, h, state, depth, location, scope, screening) {
  const t = c.theme;
  c.fill(x, y, w, h, t.side);
  const fullDetails = h >= 16;
  const meta = fullDetails ? 5 : h >= 11 ? 3 : 2;
  const stageH = h - meta - 1;
  c.text(x + 1, y, '奶蛙', t.text, { bold: true });
  const status = '● ' + state[0];
  c.text(x + w - width(status) - 1, y, status, t[state[1]], { bold: true });
  const useSixel = Boolean(s.sixelReady && depth > 1);
  let filmVisible = false, sixel = null;
  if (screening && w >= 8 && stageH >= 3) {
    if (useSixel) {
      const data = renderFilmSixel(s.tick, w, stageH, s.cellW, s.cellH, t, s.graphicsProtocol || 'sixel');
      if (data) {
        c.fill(x, y + 1, w, stageH, t.side);
        sixel = { x, y: y + 1, cols: w, rows: stageH, data };
        filmVisible = true;
      }
    }
    if (!filmVisible) filmVisible = drawFilm(c, s.tick, x, y + 1, w, stageH, depth);
  }
  const portraitVisible = !filmVisible && stageH >= 4;
  if (portraitVisible) {
    const pt = s.reduceMotion ? 0 : (s.portraitTick || 0);
    const kind = state[2];
    const override = s.railPose && s.railPose !== 'auto' ? s.railPose : '';
    const action = override || (kind === 'idleCycle'
      ? (pt === 0 ? 'stroll' : railIdleActivities[Math.floor(pt / 45) % railIdleActivities.length])
      : kind);
    const swimAngle = pt * 0.14;
    const facing = action === 'swim' ? (Math.cos(swimAngle) < 0 ? -1 : 1)
      : action === 'fish' || action === 'tea' || action === 'sleep' || action === 'sing' || action === 'stretch' || action === 'roll' ? -1
      : 1;
    const xRatio = action === 'swim' ? 0.5 + Math.sin(swimAngle) * 0.16
      : 0.50;
    const m = actionMotion(action, pt, facing, s.reduceMotion);
    const fx = m.fx === 'firefly' && t.label === '奶油' ? '' : m.fx;
    const opts = {
      xRatio, hop: m.hop, scaleX: m.scaleX, scaleY: m.scaleY, shear: m.shear, sink: m.sink,
      mirror: facing > 0, waveTick: s.reduceMotion ? 0 : Math.floor(pt / 2),
      splash: m.splash, fx, fxTick: pt, protocol: s.graphicsProtocol || 'sixel',
    };
    if (useSixel) {
      const data = renderPortraitSixel(m.pose, m.frame, w, stageH, s.cellW, s.cellH, t, opts);
      if (data) {
        c.fill(x, y + 1, w, stageH, t.sky);
        sixel = { x, y: y + 1, cols: w, rows: stageH, data };
      }
    }
    if (!sixel) drawPortrait(c, m.pose, m.frame, x, y + 1, w, stageH, depth, opts);
  }

  const top = y + h - meta;
  if (meta === 5) {
    c.text(x + 2, top + 1, '工作目录', t.idle);
    c.text(x + 2, top + 2, pathTail(location, w - 4), t.text, { bold: true });
    if (scope) c.text(x + 2, top + 3, clip(scope, w - 4), t.warn);
    c.text(x + 2, top + 4, clip('模型  ' + s.model, w - 4), t.sub);
  } else {
    c.text(x + 1, top, pathTail(location, w - 2), t.text, { bold: true });
    if (scope) c.text(x + 1, top + 1, clip(scope, w - 2), t.warn);
    if (meta === 3 || !scope) c.text(x + 1, top + meta - 1, clip(s.model, w - 2), t.sub);
  }
  return { filmVisible, portraitVisible, sixel };
}

function welcome(c, s, x, y, w, h) {
  const t = c.theme;
  const lines = h >= 11 ? 3 : h >= 7 ? 2 : 1;
  const gap = h >= lines * starters.length + 2 ? 1 : 0;
  const top = y + Math.max(0, Math.floor((h - lines * starters.length - gap * 2) / 2));
  const split = w >= 43;
  for (const [i, item] of starters.entries()) {
    const row = top + i * (lines + gap);
    if (row >= y + h) break;
    const active = s.pick === i;
    const surface = active ? t.layer : t.panel;
    c.fill(x, row, w, lines, surface);
    const at = row + (lines === 3 && split ? 1 : 0);
    c.text(x + 1, at, ' ' + item.icon + ' ', active ? t.text : t.focus, { bg: active ? surface : t.layer, bold: true });
    c.text(x + 6, at, item.title, active ? t.focus : t.text, { bold: true, limit: w - 7 });
    if (split) c.text(x + 19, at, clip(item.detail, w - 23), t.sub);
    else if (lines >= 2) c.text(x + 6, at + 1, clip(item.detail, w - 8), t.sub);
    if (active) c.text(x + w - 2, at, '›', t.focus, { bold: true });
  }
}

function menuRows(c, menu, x, y, w, h) {
  const t = c.theme, { items, index } = menu;
  if (!items.length) {
    c.text(x + 1, y, plain(menu.message || '没有匹配项'), t.idle, { limit: w - 1 });
    return;
  }
  const footer = h >= 5 ? (menu.path === 'file' ? Math.min(6, Math.floor(h / 2)) : h >= 8 && !menu.path && items[index]?.usage ? 3 : 2) : 0;
  const count = Math.max(1, h - footer);
  const first = Math.max(0, Math.min(items.length - count, index - Math.floor(count / 2)));
  const nameWidth = Math.min(26, Math.max(13, Math.floor(w * 0.34)));
  const split = w >= 32 && menu.path !== 'file';
  const showCat = split && w >= 46 && !menu.path && !menu.picker;
  const visible = items.slice(first, first + count);
  for (const [offset, item] of visible.entries()) {
    const active = first + offset === index, row = y + offset;
    if (active) {
      c.fill(x, row, w, 1, t.layer);
      c.text(x + 1, row, '›', t.focus, { bold: true });
    }
    c.text(x + 3, row, clip(plain(item.label), (split ? nameWidth : w) - 4), active ? t.focus : t.text, { bold: active });
    if (split) {
      let tx = x + nameWidth;
      if (showCat && item.category) {
        const badge = '[' + item.category + '] ';
        c.text(tx, row, badge, active ? t.brand : t.idle);
        tx += width(badge);
      }
      c.text(tx, row, clip(plain(item.title ?? item.detail), Math.max(1, x + w - tx - 1)), active ? t.text : t.sub);
    }
  }
  if (footer) {
    const top = Math.min(y + h - footer, y + visible.length + 1);
    c.fill(x, top + 1, w, footer - 1, t.panel);
    c.text(x, top, '─'.repeat(w), t.border);
    const above = first, below = Math.max(0, items.length - (first + visible.length));
    if ((above || below) && w >= 28) {
      const hint = ' ' + [above ? '↑' + above : '', below ? '↓' + below : ''].filter(Boolean).join(' ') + ' ';
      c.text(x + w - width(hint) - 1, top, hint, t.idle);
    }
    const sel = items[index];
    const preview = menu.preview || menu.more || sel.description || sel.detail;
    const lines = plain(preview).split('\n');
    if (footer >= 3 && sel?.usage && !menu.preview && !menu.more) {
      const aliasText = sel.aliases?.length ? ' · 别名 /' + sel.aliases.slice(0, 3).join(' /') : '';
      lines.push('用法 ' + sel.usage + aliasText);
    }
    for (const [i, line] of lines.slice(0, footer - 1).entries()) {
      c.text(x, top + 1 + i, '│', t.focus);
      c.text(x + 2, top + 1 + i, clip(line.replaceAll('\t', '    '), w - 3), i === 1 && footer >= 3 && sel?.usage ? t.idle : t.sub);
    }
  }
}

function documentRows(viewer, columns) {
  if (viewer.width !== columns) {
    viewer.width = columns;
    viewer.rows = viewer.lines.flatMap(raw => {
      const tone = raw.startsWith('+') ? 'good' : raw.startsWith('-') ? 'error' : raw.startsWith('@@') ? 'brand' : 'text';
      const surface = tone === 'good' ? 'added' : tone === 'error' ? 'removed' : undefined;
      return linesOf(plain(raw).replaceAll('\t', '    '), columns).map(line => ({ text: line.text, tone, surface }));
    });
  }
  return viewer.rows;
}

function header(c, s, pad, wide, state, location, scope, depth) {
  const t = c.theme, tall = c.rows >= 17, fullMark = tall && c.cols >= 39;
  const brandX = fullMark ? pad + markWidth + 2 : pad + 4;
  if (fullMark) drawMark(c, pad, 0, depth);
  else c.text(pad, 1, depth <= 1 ? 'oo' : '◉◉', t.focus, { bold: true });
  c.text(brandX, 1, 'NAIWA', t.text, { bold: true });
  c.text(brandX + 6, 1, 'CODE', t.brand, { bold: true });
  if (wide) c.text(brandX + 13, 1, '奶蛙工作台', t.sub);
  const themeX = c.cols - pad - width(t.label);
  if (themeX - brandX >= 16) c.text(themeX - 5, 1, ' F2 ', t.focus, { bg: t.layer, bold: true });
  c.text(themeX, 1, t.label, t.sub);
  if (tall && (!wide || (scope && s.cinema && s.screening))) {
    const context = scope || ('● ' + state[0] + '  ·  ' + s.model);
    c.text(brandX, 2, clip(context, c.cols - brandX - pad), scope ? t.warn : t[state[1]]);
  } else if (!wide && c.cols >= 55) {
    const space = themeX - 7 - (brandX + 12);
    c.text(brandX + 12, 1, pathTail(location, space), t.sub, { limit: space });
  }
  const ruled = tall ? 3 : 2;
  c.text(pad, ruled, '─'.repeat(c.cols - 2 * pad), t.border);
  c.text(pad, ruled, '─'.repeat(fullMark ? markWidth : 3), t.brand);
  return ruled + 1;
}

function section(c, x, y, w, title, metric, tone) {
  const t = c.theme;
  const end = w >= 31 && metric ? w - width(metric) : w;
  const label = clip(title, Math.max(1, end - (end < w ? 1 : 0)));
  c.text(x, y, label, tone, { bold: true });
  const from = width(label) + 2;
  const rule = end - from - (end < w ? 2 : 0);
  if (rule >= 4) c.text(x + from, y, '─'.repeat(rule), t.border);
  if (end < w) c.text(x + end, y, metric, t.idle);
}

function composer(c, x, y, w, innerRows, label, tone, tag) {
  const t = c.theme, end = x + w - 1;
  c.fill(x, y, w, innerRows + 2, t.panel);
  c.text(x, y, '╭' + '─'.repeat(w - 2) + '╮', t.border);
  c.text(x, y + innerRows + 1, '╰' + '─'.repeat(w - 2) + '╯', t.border);
  for (let i = 1; i <= innerRows; i++) {
    c.text(x, y + i, '│', t.border);
    c.text(end, y + i, '│', t.border);
  }
  const tagWidth = tag ? width(tag) + 2 : 0;
  c.text(x + 2, y, ' ' + clip(label, w - 7 - tagWidth) + ' ', tone, { bold: true });
  if (tag) c.text(end - tagWidth - 1, y, ' ' + tag + ' ', t.sub);
}

function hints(s, req, menu, viewer) {
  if (req?.kind === 'approval') return [['← →', '选择'], ['Enter', '确认'], ['Esc', '拒绝'], ['PgUp/Dn', '查看']];
  if (req?.kind === 'directory' || menu?.path === 'directory') return [['↑ ↓', '选择'], ['Tab', '进入目录'], ['Enter', '切换'], ['Esc', '返回']];
  if (req) return [['Enter', '回答'], ['Esc', '取消'], ['PgUp/Dn', '查看']];
  if (viewer) return [['Esc', '返回文件列表'], ['↑ ↓', '滚动'], ['PgUp/Dn · 滚轮', '翻页']];
  if (menu?.path === 'file') return [['↑ ↓', '预览'], ['Tab / Enter', '引用'], ['Esc', '返回']];
  if (menu?.picker) return [['↑ ↓', '选择'], ['Enter', '确认'], ['Esc', '返回']];
  if (menu) return [['↑ ↓', '选择'], ['Tab', '补全'], ['Enter', '打开'], ['Esc', '返回']];
  if (s.help) return [['Esc', '关闭帮助'], ['PgUp/Dn', '翻页']];
  if (s.pick >= 0) return [['Tab / ↑ ↓', '选择'], ['Enter', '填入'], ['Esc', '返回']];
  if (s.running) {
    if (s.phase === 'reviewing') return [['Enter', '排队'], ['PgUp/Dn · 滚轮', '翻看记录'], ['Ctrl+C', '退出']];
    const groups = [['Enter', '排队'], ['Esc', '停止本轮'], ['PgUp/Dn · 滚轮', '翻看记录']];
    if (s.screening) groups.push(['F3', s.cinema ? '缩小短片' : '放大短片'], ['F5', '换片']);
    return [...groups, ['Ctrl+C', '退出']];
  }
  if (!s.items.length) return [['Enter', '发送'], ['Tab', '选起点'], ['/', '命令'], ['@', '文件'], ['F1', '帮助']];
  return [['Enter', '发送'], ['PgUp/Dn · 滚轮', '翻看记录'], ['F4', '工具详情'], ['F1', '帮助']];
}

function keys(c, x, y, w, groups) {
  const t = c.theme, end = x + w;
  for (const [key, label] of groups) {
    const n = width(key), size = n + 1 + width(label);
    if (x + size > end) break;
    c.text(x, y, key, t.focus, { bold: true, bg: t.side });
    c.text(x + n, y, ' ' + label, t.sub);
    x += size + 3;
  }
}

export function renderScreen(s, columns, height, depth = 24) {
  const cols = Math.max(1, columns), rows = Math.max(1, height);
  const t = themes[s.theme], c = new Canvas(cols, rows, t);
  const req = s.request, menu = s.menu, viewer = !req && s.viewer;
  const screening = Boolean(s.screening && !menu);
  const state = states[req?.kind || (s.stopping ? 'stopping' : !s.running && menu?.path === 'directory' ? 'directory' : s.phase)];
  const editing = req?.kind === 'secret' ? { text: '•'.repeat(s.field.text.length), caret: s.field.caret } : s.field;
  const labels = requestLabels[req?.kind];
  const location = locationLabel(s.projectRoot, s.cwd);
  const scope = outside(s.projectRoot, s.cwd) ? '项目外 · 默认写入范围 ' + (basename(s.projectRoot) || s.projectRoot) : '';
  const title = labels?.title ?? viewer?.title ?? menu?.title ?? (s.help ? '键盘与命令' : s.items.length ? '工作记录' : '从哪里开始？');
  const helpRows = cachedHelpRows;
  let cursor = null, maxScroll = 0, filmVisible = false, portraitVisible = false, sixel = null;

  if (cols < 28 || rows < 12) {
    const inputWidth = Math.max(2, cols - 1);
    let page = Math.max(1, rows - 2), bodyY = 1;
    c.text(0, 0, clip('Naiwa · ' + (req || viewer || menu || s.help ? title : state[0]), cols), t.brand, { bold: true });
    if (screening && cols >= 16 && page >= 6) {
      const filmH = stackedFilmRows(cols, page, s.cinema, 1);
      filmVisible = drawFilm(c, s.tick, 0, bodyY, cols, filmH, depth);
      bodyY += filmH; page -= filmH;
    }
    if (rows > 2) {
      if (req) maxScroll = viewport(c, linesOf(req.prompt.trim(), cols), 0, 1, cols, page, req.scroll, false);
      else if (viewer) maxScroll = viewport(c, documentRows(viewer, cols), 0, 1, cols, page, viewer.scroll, false);
      else if (menu) menuRows(c, menu, 0, 1, cols, page);
      else if (s.help) maxScroll = viewport(c, helpRows(cols), 0, 1, cols, page, s.helpScroll, false);
      else if (s.items.length) maxScroll = viewport(c, s.transcript(cols), 0, bodyY, cols, page, s.scroll, true);
      else welcome(c, s, 0, 1, cols, page);
    }
    c.fill(0, rows - 1, cols, 1, t.base);
    if (req?.kind === 'approval') {
      const choices = req.choice === 1 ? '  N 拒绝  › Y 允许一次' : '› N 拒绝    Y 允许一次';
      c.text(0, rows - 1, clip(choices, cols), t.warn);
    }
    else if (viewer) c.text(0, rows - 1, clip('Esc 返回文件列表', cols), t.sub);
    else {
      const ed = editorLayout(editing.text, editing.caret, inputWidth);
      c.text(0, rows - 1, ed.rows[ed.row].text || clip('描述任务…', cols), editing.text ? t.text : t.idle);
      if (!s.help && !s.closed) cursor = { x: Math.min(cols - 1, ed.col), y: rows - 1 };
    }
    return { canvas: c, cursor, maxScroll, page, inputWidth, filmVisible };
  }

  const pad = cols >= 60 ? 3 : 1, wide = cols >= 72 && rows >= 23;
  const headerH = header(c, s, pad, wide, state, location, scope, depth);
  const inputX = pad + 4, inputWidth = Math.max(2, cols - inputX - pad - 2);
  const ed = editorLayout(editing.text, editing.caret, inputWidth);
  const visibleInput = req?.kind === 'approval' || viewer ? 1 : Math.min(Math.max(1, Math.floor(rows / 7)), 4, ed.rows.length);
  const composerY = rows - visibleInput - 3;
  let y = headerH + (rows >= 20 ? 1 : 0);
  let h = Math.max(2, composerY - y - (screening && s.cinema ? 0 : 1));
  let x = pad, w = cols - 2 * pad;
  if (wide && !(screening && s.cinema)) {
    const railW = Math.min(38, Math.max(20, Math.floor(cols * 0.275)));
    ({ filmVisible, portraitVisible, sixel } = rail(c, s, x, y, railW, h, state, depth, location, scope, screening));
    x += railW + 3; w -= railW + 3;
  } else if (screening && h >= 5) {
    const useSixel = Boolean(s.sixelReady && depth > 1);
    if (w >= 36) {
      const fitted = Math.min(w - 17, (h - 1) * filmColumnsPerRow);
      const filmW = s.cinema ? fitted : Math.min(fitted, Math.floor(w * 0.48));
      if (useSixel) {
        const data = renderFilmSixel(s.tick, filmW, h, s.cellW, s.cellH, t, s.graphicsProtocol || 'sixel');
        if (data) {
          c.fill(x, y, filmW, h, t.side);
          sixel = { x, y, cols: filmW, rows: h, data };
          filmVisible = true;
        }
      }
      if (!filmVisible) filmVisible = drawFilm(c, s.tick, x, y, filmW, h, depth);
      x += filmW + 2; w -= filmW + 2;
    } else {
      const filmH = stackedFilmRows(w, h, s.cinema, 2);
      filmVisible = drawFilm(c, s.tick, x, y, w, filmH, depth);
      y += filmH; h -= filmH;
    }
  }

  const metric = menu ? (menu.items.length ? (menu.index + 1) + ' / ' + menu.items.length : '0 项') :
    s.turns && !req && !viewer && !s.help ? (s.scroll ? '↑ 上翻记录' : s.turns + ' 轮 · ' + s.tools + ' 次工具') : '';
  const heading = wide && screening && s.cinema ? state[0] + ' · ' + title : title;
  section(c, x, y, w, heading, metric, req ? t[state[1]] : t.text);
  const bodyY = y + (h >= 7 ? 2 : 1), bodyH = Math.max(1, h - (bodyY - y));
  if (req) maxScroll = viewport(c, linesOf(req.prompt.trim(), w), x, bodyY, w, bodyH, req.scroll, false);
  else if (viewer) maxScroll = viewport(c, documentRows(viewer, w), x, bodyY, w, bodyH, viewer.scroll, false);
  else if (menu) menuRows(c, menu, x, bodyY, w, bodyH);
  else if (s.help) maxScroll = viewport(c, helpRows(w), x, bodyY, w, bodyH, s.helpScroll, false);
  else if (!s.items.length) welcome(c, s, x, bodyY, w, bodyH);
  else maxScroll = viewport(c, s.transcript(w), x, bodyY, w, bodyH, s.scroll, true);

  const accent = req ? t[state[1]] : t.focus;
  const label = labels?.input ?? (viewer ? '文件差异' : menu?.path === 'directory' ? '目录路径' : menu?.picker ? '筛选' :
    s.queueSize ? '已排队 ' + s.queueSize + ' · 继续输入' : s.running ? '追加任务' : '输入任务');
  const tag = !wide && headerH === 3 && cols >= 38 ? '● ' + state[0] : '';
  composer(c, pad, composerY, cols - 2 * pad, visibleInput, label, accent, tag);
  if (req?.kind === 'approval') {
    let bx = inputX;
    for (const [i, option] of ['拒绝', '仅允许本次'].entries()) {
      const chosen = req.choice === i, text = (chosen ? '› ' : '  ') + option + ' ';
      c.text(bx, composerY + 1, text, chosen ? t.button : t.sub, { bg: chosen ? t.warn : t.layer, bold: chosen });
      bx += width(text) + 2;
    }
  } else if (viewer) {
    const first = Math.min(viewer.scroll, maxScroll), total = viewer.rows.length;
    const range = total ? '显示 ' + (first + 1) + '–' + Math.min(total, first + bodyH) + ' 行，共 ' + total + ' 行' : '空差异';
    c.text(inputX, composerY + 1, clip(range, inputWidth), t.sub);
  }
  else {
    c.text(pad + 2, composerY + 1, '›', accent, { bold: true });
    const first = Math.max(0, ed.row - visibleInput + 1);
    for (let i = 0; i < visibleInput; i++) c.text(inputX, composerY + 1 + i, ed.rows[first + i]?.text || '', t.text, { limit: inputWidth });
    const placeholder = req?.kind === 'directory' || menu?.path === 'directory' ? '输入目录或用方向键选择' :
      req ? '输入回答，回车确认' : menu?.picker ? '输入名称或关键词' : '描述任务，或输入 / 打开命令、@ 引用文件';
    if (!editing.text) c.text(inputX, composerY + 1, clip(placeholder, inputWidth), t.idle);
    if ((req || (!s.help && s.pick < 0)) && !s.closed) cursor = { x: inputX + ed.col, y: composerY + 1 + ed.row - first };
  }
  const groups = hints(s, req, menu, viewer);
  if (menu?.more && menu.path === 'file') groups.push(['·', menu.more]);
  keys(c, pad, rows - 1, cols - 2 * pad, groups);
  return { canvas: c, cursor, maxScroll, page: Math.max(1, bodyH - 1), inputWidth, filmVisible, portraitVisible, sixel };
}
