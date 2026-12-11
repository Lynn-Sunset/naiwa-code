import { randomUUID } from 'node:crypto';
import { readFile, stat, unlink } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { emitKeypressEvents } from 'node:readline';
import { commandParts, filterOptions, findCommand } from '../commands.mjs';
import { CompletionSound } from '../completion-sound.mjs';
import { plain } from '../terminal.mjs';
import { Canvas, clip, editorLayout, linesOf, segmenter, themes, width } from '../tui/cells.mjs';
import { unquotePath } from '../tui/path-picker.mjs';
import { actionMotion, clearGraphics, drawPortrait, GraphicsProbe, graphicsQuery, renderPortraitSixel } from '../tui/portrait.mjs';

const emptyEditor = () => ({ text: '', caret: 0 });
const explainPrompt = '根据当前任务和实际工具记录，说明已经完成什么、正在做什么，以及是否有失败。';
const poseCycle = ['auto', 'stroll', 'fish', 'tea', 'sing', 'stretch', 'sleep', 'roll', 'swim', 'tool', 'thinking', 'done', 'celebrate'];
const poseLabels = {
  auto: '跟随', stroll: '散步', fish: '钓鱼', tea: '喝茶', sing: '听歌',
  stretch: '伸懒腰', sleep: '打盹', roll: '打滚', swim: '游泳',
  tool: '骑车', thinking: '思考', done: '大笑', celebrate: '庆祝',
};
const poseAliases = {
  auto: 'auto', '跟随': 'auto', '自动': 'auto',
  idle: 'stroll', stroll: 'stroll', '散步': 'stroll', '待命': 'stroll', '溜达': 'stroll',
  fish: 'fish', '钓鱼': 'fish', '钓': 'fish',
  tea: 'tea', '喝茶': 'tea', '茶': 'tea', '摸鱼': 'tea',
  sing: 'sing', music: 'sing', '听歌': 'sing', '哼歌': 'sing', '唱歌': 'sing', '音乐': 'sing', '耳机': 'sing',
  stretch: 'stretch', '伸懒腰': 'stretch', '拉伸': 'stretch', '懒腰': 'stretch', '哈欠': 'stretch',
  sleep: 'sleep', '打盹': 'sleep', '睡觉': 'sleep', '睡': 'sleep', '午睡': 'sleep',
  roll: 'roll', '打滚': 'roll', '躺平': 'roll', '翻滚': 'roll',
  swim: 'swim', '游泳': 'swim', '泡澡': 'swim', '游': 'swim',
  tool: 'tool', cycle: 'tool', '骑车': 'tool', '工具': 'tool',
  thinking: 'thinking', think: 'thinking', fold: 'thinking', '思考': 'thinking', '抱臂': 'thinking',
  done: 'done', laugh: 'done', '大笑': 'done', '笑': 'done',
  celebrate: 'celebrate', '庆祝': 'celebrate', '欢呼': 'celebrate',
};
const idleActivities = ['stroll', 'fish', 'tea', 'sing', 'stretch', 'sleep', 'roll', 'swim'];
const phaseLabels = {
  starting: '连接中', idle: '待命', switching: '切换中', preparing: '准备中',
  thinking: '思考中', tool: '执行工具', reviewing: '整理差异', done: '本轮完成',
  stopped: '已停止', stopping: '正在停止', error: '需检查', approval: '等授权', question: '等回答',
};
const phaseTones = {
  idle: 'good', done: 'good', thinking: 'brand', tool: 'brand', preparing: 'brand',
  reviewing: 'brand', switching: 'brand', approval: 'warn', question: 'warn', stopping: 'warn', error: 'error',
};
const mimeByExt = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
};

const petCommandDefs = [
  ['pet', '摸摸奶蛙', '挠痒痒，奶蛙会害羞扭来扭去大笑', ['摸摸', 'tickle']],
  ['pure', '纯桌宠模式', '收起聊天区，只看池塘和奶蛙', ['纯桌宠', '只看奶蛙', 'hide']],
  ['pose', '切换动作', '轮换动作，或 /pose 钓鱼|喝茶|听歌|伸懒腰|打盹|打滚|游泳|骑车|思考|大笑|庆祝|散步|跟随', ['动作']],
  ['explain', '解读进度', '让奶蛙根据工具记录总结主任务进度', ['解读']],
  ['progress', '工具进度', '查看主会话最近 12 条工具记录与输出', ['进度', 'tools']],
  ['chat', '返回伴聊', '切回奶蛙聊天记录', ['伴聊']],
  ['relay', '转达主会话', '确认后转达给主会话（留空填入上一条建议）', ['转达']],
  ['img', '附加图片', '/img <路径> 附加本地图片，不带路径则清除', ['图片']],
  ['mute', '声音开关', '开启或静音奶蛙笑声', ['静音', 'sound']],
  ['theme', '切换主题', '在夜墨和奶油之间切换', ['主题']],
  ['hd', '高清像素', '切换 Sixel / Kitty / iTerm2 原生高清像素与 Unicode 像素', ['高清', 'sixel', 'kitty']],
  ['help', '命令帮助', '查看全部 / 命令', ['帮助']],
  ['exit', '退出桌宠', '关闭这个桌宠终端窗口', ['quit', '退出']],
];
export const petCommands = petCommandDefs.map(([name, title, description, aliases = []]) =>
  ({ name, title, description, aliases, label: '/' + name, detail: title + ' · ' + description, value: name }));

function activeAction(app) {
  if (app.tickledUntil > Date.now()) return 'tickle';
  if (app.celebrateUntil > Date.now()) return 'celebrate';
  if (app.pending) return 'thinking';
  if (app.pose !== 'auto') return app.pose;
  const phase = app.state?.phase;
  if (phase === 'tool') return 'tool';
  if (phase === 'thinking' || phase === 'preparing' || phase === 'reviewing') return 'thinking';
  if (phase === 'approval' || phase === 'question' || phase === 'stopping' || phase === 'error') return 'alert';
  if (phase === 'done') return 'done';
  return app.idleActivity || 'stroll';
}

function petChatRows(app, columns) {
  const rows = [];
  function pushLines(text, tone, indent = 2, bold = false, code = false) {
    for (const part of linesOf(plain(text).replaceAll('\t', '    '), Math.max(2, columns - indent)))
      rows.push({ text: part.text, tone, indent, bold, code });
  }
  function pushBody(text, tone = 'text') {
    let code = false;
    for (const part of plain(text).split('\n')) {
      if (part.trimStart().startsWith('~~~') || part.trimStart().startsWith('```')) {
        code = !code;
        if (code) pushLines(part.trim().slice(3).trim() || '代码', 'sub', 2, true, true);
      } else pushLines(part, tone, 2, false, code);
    }
  }
  for (const row of app.rows) {
    const relay = row.kind === 'relay';
    rows.push({ text: relay ? '你 → 主会话' : '你', tone: relay ? 'warn' : 'focus', bold: true });
    if (row.filename) pushLines('[图片 · ' + row.filename + ']', 'sub', 2);
    pushBody(row.question);
    rows.push({ text: relay ? '转达回执' : '奶蛙', tone: relay ? 'good' : 'brand', bold: true });
    pushBody(row.answer);
    rows.push({ text: '', tone: 'text', indent: 0 });
  }
  if (app.pending) {
    rows.push({ text: '奶蛙', tone: 'brand', bold: true });
    pushBody(app.streaming || '正在思考…', app.streaming ? 'text' : 'idle');
    rows.push({ text: '', tone: 'text', indent: 0 });
  }
  if (app.notice) {
    pushLines(app.notice, app.noticeTone || 'sub', 0);
    rows.push({ text: '', tone: 'text', indent: 0 });
  }
  if (rows.length) rows.pop();
  return rows;
}

function viewport(canvas, rows, x, y, w, h, scroll, bottom) {
  const t = canvas.theme, max = Math.max(0, rows.length - h);
  const offset = Math.min(Math.max(0, scroll), max);
  const first = bottom ? max - offset : offset;
  for (const [i, line] of rows.slice(first, first + h).entries()) {
    const indent = line.indent ?? 0;
    if (line.code) {
      canvas.fill(x + 1, y + i, w - 1, 1, t.panel);
      canvas.text(x, y + i, '│', t.border);
    }
    canvas.text(x + indent, y + i, line.text, t[line.tone || 'text'], { bold: line.bold, limit: w - indent });
  }
  return max;
}

function drawSlashMenu(c, menu, x, y, w, h) {
  const t = c.theme, { items, index } = menu;
  if (!items.length) {
    c.text(x + 1, y, '没有匹配的命令', t.idle, { limit: w - 1 });
    return;
  }
  const count = Math.max(1, h);
  const first = Math.max(0, Math.min(items.length - count, index - Math.floor(count / 2)));
  const nameW = Math.min(14, Math.max(10, Math.floor(w * 0.28)));
  for (const [off, item] of items.slice(first, first + count).entries()) {
    const active = first + off === index, row = y + off;
    if (active) {
      c.fill(x, row, w, 1, t.layer);
      c.text(x + 1, row, '›', t.focus, { bold: true });
    }
    c.text(x + 3, row, clip(item.label, nameW - 3), active ? t.focus : t.text, { bold: active });
    if (w > nameW + 6) c.text(x + nameW + 1, row, clip(item.title + ' · ' + item.description, w - nameW - 2), active ? t.text : t.sub);
  }
}

export function renderTerminalPet(app, columns, height, depth = 24) {
  const cols = Math.max(1, columns), rows = Math.max(1, height);
  const t = themes[app.theme] ?? themes.ink;
  const c = new Canvas(cols, rows, t);
  let cursor = null, maxScroll = 0, page = 5, inputWidth = Math.max(2, cols - 4);
  const phase = app.state?.phase ?? 'starting';
  const statusText = app.online ? (phaseLabels[phase] || phase) : '已断开';
  const statusTone = app.online ? (phaseTones[phase] || 'sub') : 'error';

  // Header row
  c.fill(0, 0, cols, 1, t.side);
  c.text(1, 0, depth <= 1 ? 'oo' : '◉◉', t.focus, { bold: true });
  c.text(4, 0, '奶蛙桌宠', t.brand, { bold: true });
  const action = activeAction(app);
  const badge = '● ' + statusText;
  const bx = Math.max(13, cols - width(badge) - 1);
  c.text(bx, 0, clip(badge, cols - bx - 1), t[statusTone], { bold: true });

  if (app.viewer) {
    const viewY = 1, viewH = Math.max(1, rows - 3);
    c.text(1, viewY, clip(app.viewer.title, cols - 2), t.brand, { bold: true });
    const docRows = app.viewer.lines.flatMap(l => linesOf(plain(l).replaceAll('\t', '    '), Math.max(2, cols - 2)).map(r => ({ text: r.text, tone: 'text' })));
    maxScroll = viewport(c, docRows, 1, viewY + 1, Math.max(2, cols - 2), Math.max(1, viewH - 1), app.viewer.scroll, false);
    page = Math.max(1, viewH - 2);
    c.fill(0, rows - 1, cols, 1, t.side);
    c.text(1, rows - 1, clip('Esc 返回 · ↑↓/滚轮 滚动', cols - 2), t.sub);
    return { canvas: c, cursor, maxScroll, page, inputWidth, stageTop: 0, stageBottom: 0 };
  }

  const menu = app.menu;
  const purePet = app.purePet || rows < 14;
  const hasPane = Boolean(menu) || app.rows.length > 0 || Boolean(app.pending) || Boolean(app.notice) || app.tab === 'progress' || app.relayMode;
  const stageTop = 1;
  let stageH;
  if (purePet) {
    stageH = Math.max(4, rows - 3);
  } else if (hasPane) {
    stageH = Math.max(7, Math.min(14, Math.floor((rows - 5) * 0.48)));
  } else {
    stageH = Math.max(9, rows - 7);
  }
  const stageBottom = stageTop + stageH;
  const moving = Boolean(app.targetX !== null || (action === 'stroll' && app.pauseTicks === 0) || action === 'swim' || action === 'tool');
  const m = actionMotion(action, app.animTick, app.facing, app.reduceMotion, moving);
  const fx = m.fx === 'firefly' && app.theme !== 'ink' ? '' : m.fx;
  const hop = Math.max(app.hop, m.hop);
  const opts = {
    xRatio: app.xRatio, hop, scaleX: m.scaleX, scaleY: m.scaleY, shear: m.shear, sink: m.sink,
    mirror: app.facing > 0,
    waveTick: app.reduceMotion ? 0 : Math.floor(app.animTick / 2),
    splash: Math.max(app.splash, m.splash), fx, fxTick: app.animTick,
    protocol: app.graphicsProtocol || 'sixel',
  };
  const useSixel = Boolean(app.sixelReady && app.hd && depth > 1 && stageH >= 6);
  let sixel = null;
  if (useSixel) {
    c.fill(0, stageTop, cols, stageH, t.sky);
    const data = renderPortraitSixel(m.pose, m.frame, cols, stageH, app.cellW, app.cellH, t, opts);
    if (data) sixel = { x: 0, y: stageTop, cols, rows: stageH, data };
  } else {
    drawPortrait(c, m.pose, m.frame, 0, stageTop, cols, stageH, depth, opts);
  }

  if (purePet) {
    const infoY = rows - 2;
    c.fill(0, infoY, cols, 2, t.side);
    const taskLine = app.state?.task ? '主任务 · ' + plain(app.state.task).replace(/\s+/g, ' ') : (app.state?.project || '奶蛙工作台');
    c.text(1, infoY, clip(taskLine, cols - 2), t.sub);
    c.text(1, rows - 1, clip('点奶蛙摸摸 · 空格摸摸 · ←→ 散步 · Enter / Esc 回到聊天', cols - 2), t.idle);
    return { canvas: c, cursor: null, maxScroll: 0, page: 1, inputWidth, stageTop, stageBottom, sixel };
  }

  // Divider with active view label
  const divY = stageBottom;
  const tabLabel = menu ? ' 斜杠命令 ' : app.tab === 'progress' ? ' 工具进度 (/chat 返回伴聊) ' : ' 伴聊 (输入 / 查看命令) ';
  c.text(0, divY, '─'.repeat(cols), t.border);
  c.text(1, divY, clip(tabLabel, cols - 2), t.brand, { bold: true });
  const rightMeta = app.state?.project ? ' ' + plain(app.state.project) + ' ' : '';
  if (cols - width(tabLabel) - width(rightMeta) > 4) {
    c.text(cols - width(rightMeta) - 1, divY, rightMeta, t.idle);
  }

  // Composer at bottom (3 rows + 1 hint row)
  const inputX = 5;
  inputWidth = Math.max(2, cols - inputX - 2);
  const ed = editorLayout(app.editor.text, app.editor.caret, inputWidth);
  const visibleInput = Math.min(2, Math.max(1, ed.rows.length));
  const composerH = visibleInput + 2;
  const composerY = rows - composerH - 1;
  const bodyY = divY + 1;
  const bodyH = Math.max(0, composerY - bodyY);
  page = Math.max(1, bodyH - 1);

  if (bodyH > 0) {
    if (menu) {
      drawSlashMenu(c, menu, 1, bodyY, Math.max(4, cols - 2), bodyH);
    } else if (app.tab === 'progress') {
      const tools = app.tools();
      if (!tools.length) {
        c.text(2, bodyY, clip('主会话暂无工具调用记录。输入 /explain 让奶蛙解读。', cols - 4), t.idle);
      } else {
        const index = Math.max(0, Math.min(tools.length - 1, app.toolIndex));
        const first = Math.max(0, Math.min(tools.length - bodyH, index - Math.floor(bodyH / 2)));
        for (const [off, item] of tools.slice(first, first + bodyH).entries()) {
          const active = first + off === index, y = bodyY + off;
          const [mark, tone] = item.pending ? ['›', 'brand'] : item.failed ? ['×', 'error'] : ['●', 'good'];
          if (active) {
            c.fill(1, y, cols - 2, 1, t.layer);
            c.text(1, y, '›', t.focus, { bold: true });
          }
          const line = mark + ' ' + item.name + (item.target ? ' ' + item.target.replace(/\s+/g, ' ') : '');
          c.text(3, y, clip(line, cols - 4), active ? t.focus : t[tone], { bold: active });
        }
      }
    } else if (hasPane) {
      const chatRows = petChatRows(app, Math.max(4, cols - 2));
      maxScroll = viewport(c, chatRows, 1, bodyY, Math.max(4, cols - 2), bodyH, app.scroll, true);
    } else {
      const taskSummary = app.state?.task ? '当前主任务：' + plain(app.state.task).replace(/\s+/g, ' ') : '点池塘里的奶蛙摸摸头，或输入 / 查看全部命令';
      c.text(2, bodyY, clip(taskSummary, cols - 4), t.sub);
    }
  }

  // Composer box
  const accent = app.relayMode ? t.warn : t.brand;
  const boxLabel = app.pending ? '奶蛙回复中 · Esc 停止'
    : app.relayMode ? '确认转达给主会话 · Enter 发送'
    : app.attachment ? '给奶蛙 · 附件 ' + app.attachment.name
    : '和奶蛙聊';
  c.fill(1, composerY, cols - 2, composerH, t.panel);
  const innerW = Math.max(2, cols - 4);
  c.text(1, composerY, '╭' + '─'.repeat(innerW) + '╮', t.border);
  c.text(1, composerY + composerH - 1, '╰' + '─'.repeat(innerW) + '╯', t.border);
  for (let i = 1; i < composerH - 1; i++) {
    c.text(1, composerY + i, '│', t.border);
    c.text(cols - 2, composerY + i, '│', t.border);
  }
  c.text(3, composerY, ' ' + clip(boxLabel, Math.max(2, innerW - 4)) + ' ', accent, { bold: true });
  c.text(3, composerY + 1, '›', accent, { bold: true });
  const firstRow = Math.max(0, ed.row - visibleInput + 1);
  for (let i = 0; i < visibleInput; i++) {
    c.text(inputX, composerY + 1 + i, ed.rows[firstRow + i]?.text || '', t.text, { limit: inputWidth });
  }
  if (!app.editor.text) {
    const ph = app.relayMode ? '编辑要转达的文字，Enter 发送，Esc 取消'
      : app.tab === 'progress' ? '↑↓ 选工具 Enter 看输出，或输入 / 命令'
      : '和奶蛙聊，或输入 / 打开命令菜单…';
    c.text(inputX, composerY + 1, clip(ph, inputWidth), t.idle);
  }
  if (!app.pending && !app.closed) cursor = { x: Math.min(cols - 2, inputX + ed.col), y: composerY + 1 + ed.row - firstRow };

  // Bottom hint line — clean & simple, no Ctrl shortcut clutter
  c.fill(0, rows - 1, cols, 1, t.side);
  const footer = menu
    ? '↑↓ 选择 · Enter 执行 · Tab 补全 · Esc 收起'
    : app.relayMode
    ? 'Enter 确认转达 · Esc 取消转达'
    : '输入消息或 / 打开命令 · 点奶蛙摸摸 · Esc 退出';
  c.text(1, rows - 1, clip(footer, cols - 2), t.idle);
  return { canvas: c, cursor, maxScroll, page, inputWidth, stageTop, stageBottom, sixel };
}

export class TerminalPetApp {
  constructor({ origin, token, theme = 'ink', input = process.stdin, output = process.stderr, soundEnabled }) {
    Object.assign(this, { origin, token, input, output });
    this.theme = theme === 'cream' ? 'cream' : 'ink';
    const detectedDepth = process.env.NO_COLOR ? 1 : (output.getColorDepth?.() ?? 24);
    const forceTrueColor = !process.env.NO_COLOR && process.env.TERM !== 'dumb' &&
      (/truecolor|24bit/i.test(process.env.COLORTERM || '') || Boolean(process.env.WT_SESSION || process.env.WSL_DISTRO_NAME));
    this.depth = forceTrueColor ? Math.max(detectedDepth, 24) : detectedDepth;
    this.reduceMotion = process.env.NAIWA_REDUCE_MOTION === '1';
    this.mouse = process.env.NAIWA_MOUSE !== '0';
    this.sound = soundEnabled ? new CompletionSound() : null;
    this.online = false;
    this.closed = false;
    this.opened = false;
    this.purePet = false;
    this.tab = 'chat';
    this.pose = 'auto';
    this.muted = false;
    this.state = null;
    this.scope = null;
    this.revision = -1;
    this.rows = [];
    this.editor = emptyEditor();
    this.relayMode = false;
    this.attachment = null;
    this.pending = null;
    this.streaming = '';
    this.notice = '';
    this.noticeTone = 'sub';
    this.scroll = 0;
    this.toolIndex = 0;
    this.menuIndex = 0;
    this.menuQuery = undefined;
    this.dismissed = undefined;
    this.viewer = null;
    this.failures = 0;
    this.animTick = 0;
    this.xRatio = 0.5;
    this.targetX = null;
    this.facing = 1;
    this.hop = 0;
    this.hopVel = 0;
    this.splash = 0;
    this.pauseTicks = 18;
    this.idleActivityIdx = 0;
    this.idleActivity = idleActivities[0];
    this.activityTicks = 65;
    this.tickledUntil = 0;
    this.celebrateUntil = 0;
    this.tickleCount = 0;
    this.mouseReading = undefined;
    this.mouseText = '';
    this.hd = process.env.NAIWA_SIXEL !== '0' && process.env.NAIWA_GRAPHICS !== '0';
    this.sixelProbe = new GraphicsProbe(() => { this.previous = null; this.lastSixel = ''; this.redraw(); });
    this.lastSixel = '';
    this.hadSixel = false;
    this.lastGraphicsProtocol = '';
    this.done = Promise.withResolvers();
  }

  get graphicsProtocol() { return this.hd && this.depth > 1 ? this.sixelProbe.protocol : ''; }
  get sixelReady() { return Boolean(this.graphicsProtocol); }
  get cellW() { return this.sixelProbe.cellW; }
  get cellH() { return this.sixelProbe.cellH; }

  get menu() {
    if (this.viewer || this.purePet || this.pending || this.relayMode) return null;
    const input = this.editor.text;
    if (!/^\/[^\s/]*$/u.test(input) || this.dismissed === input) return null;
    const query = input.slice(1);
    const items = filterOptions(petCommands, query);
    if (query !== this.menuQuery) {
      this.menuQuery = query;
      this.menuIndex = 0;
    }
    this.menuIndex = Math.min(this.menuIndex, Math.max(0, items.length - 1));
    return { items, index: this.menuIndex };
  }

  async api(path, body, signal) {
    const headers = { Authorization: 'Bearer ' + this.token };
    if (body) headers['Content-Type'] = 'application/json';
    const res = await fetch(this.origin + '/api/' + path, {
      method: body ? 'POST' : 'GET', headers, signal,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || '工作台连接失败。');
    return res;
  }

  tools() { return [...(this.state?.tools || [])].reverse(); }

  tickle() {
    this.tickledUntil = Date.now() + 2400;
    this.tickleCount++;
    if (!this.muted && this.state?.sound !== false) this.sound?.enqueue();
    this.redraw();
  }

  stepAnimation() {
    this.animTick++;
    if (this.splash > 0) this.splash--;
    if (this.hop > 0 || this.hopVel > 0) {
      const wasAirborne = this.hop > 0.3;
      this.hop = Math.max(0, this.hop + this.hopVel);
      this.hopVel -= 0.24;
      if (this.hop === 0) {
        this.hopVel = 0;
        if (wasAirborne) this.splash = 3;
      }
    }
    const phase = this.state?.phase;
    const isAutoIdle = this.pose === 'auto' && !this.pending && this.tickledUntil <= Date.now() && this.celebrateUntil <= Date.now()
      && !['tool', 'thinking', 'preparing', 'reviewing', 'approval', 'question', 'stopping', 'error', 'done'].includes(phase);
    if (isAutoIdle && this.targetX === null) {
      if (--this.activityTicks <= 0) {
        this.idleActivityIdx = (this.idleActivityIdx + 1) % idleActivities.length;
        this.idleActivity = idleActivities[this.idleActivityIdx];
        this.activityTicks = 95;
        if (this.idleActivity === 'swim') this.splash = 3;
        if (this.idleActivity === 'fish') this.facing = this.xRatio > 0.55 ? -1 : 1;
      }
    }
    const action = activeAction(this);
    if (this.targetX !== null) {
      const diff = this.targetX - this.xRatio;
      if (Math.abs(diff) < 0.018) {
        this.xRatio = this.targetX;
        this.targetX = null;
        this.pauseTicks = 22;
      } else {
        this.facing = diff > 0 ? 1 : -1;
        this.xRatio += Math.sign(diff) * Math.min(Math.abs(diff), 0.024);
      }
    } else if (action === 'thinking') {
      if (this.animTick % 26 === 0) this.facing = -this.facing;
    } else if (action === 'fish') {
      if (this.xRatio > 0.65) this.facing = -1;
      else if (this.xRatio < 0.35) this.facing = 1;
    } else if (action === 'swim') {
      this.xRatio += this.facing * 0.012;
      if (this.xRatio >= 0.76) { this.xRatio = 0.76; this.facing = -1; this.splash = Math.max(this.splash, 2); }
      else if (this.xRatio <= 0.24) { this.xRatio = 0.24; this.facing = 1; this.splash = Math.max(this.splash, 2); }
    } else if (action === 'stroll' || action === 'tool') {
      if (this.pauseTicks > 0) {
        this.pauseTicks--;
        if (action === 'stroll' && this.pauseTicks === 10 && this.animTick % 5 === 0) this.facing = -this.facing;
      } else {
        const speed = action === 'tool' ? 0.018 : 0.011;
        this.xRatio += this.facing * speed;
        if (this.xRatio >= 0.78) {
          this.xRatio = 0.78; this.facing = -1; this.pauseTicks = action === 'stroll' ? 24 : 3;
          if (action === 'tool') this.splash = Math.max(this.splash, 2);
        } else if (this.xRatio <= 0.22) {
          this.xRatio = 0.22; this.facing = 1; this.pauseTicks = action === 'stroll' ? 24 : 3;
          if (action === 'tool') this.splash = Math.max(this.splash, 2);
        }
      }
    }
    this.redraw();
  }

  async poll() {
    if (this.closed) return;
    try {
      const next = await (await this.api('state')).json();
      const prev = this.state;
      const target = next.session + '/' + next.model;
      this.online = true;
      this.failures = 0;
      this.state = next;
      if (typeof next.prefs?.muted === 'boolean') this.muted = next.prefs.muted;
      if (target !== this.scope) {
        this.scope = target;
        this.pending?.abort();
        this.pending = null;
        this.streaming = '';
        this.rows = [];
        this.revision = -1;
        this.notice = '';
        this.scroll = 0;
      } else if (prev && next.completions > prev.completions) {
        this.celebrateUntil = Date.now() + 2600;
        this.hop = 1.6;
        this.hopVel = 0.4;
      }
      if (next.session && this.revision !== next.revision && !this.pending) {
        const q = new URLSearchParams({ session: next.session });
        const list = await (await this.api('history?' + q)).json();
        if (this.scope === target) {
          this.rows = list;
          this.revision = next.revision;
        }
      }
      this.redraw();
    } catch {
      if (++this.failures >= 3) {
        this.online = false;
        this.redraw();
        setTimeout(() => this.close(), 1800).unref();
        return;
      }
    }
    if (!this.closed) this.pollTimer = setTimeout(() => this.poll(), 900);
  }

  open() {
    this.wasRaw = Boolean(this.input.isRaw);
    const probe = this.depth > 1 && process.env.NAIWA_SIXEL !== '0' && process.env.NAIWA_GRAPHICS !== '0' ? graphicsQuery : '';
    this.output.write('\x1b]0;奶蛙桌宠\x07\x1b[?1049h\x1b[?25l\x1b[?2004h' + (this.mouse ? '\x1b[?1000h\x1b[?1006h' : '') + probe);
    this.opened = true;
    emitKeypressEvents(this.input);
    this.input.setRawMode?.(true);
    this.input.on('keypress', this.keypress);
    this.input.once('end', this.onClose);
    this.output.on('resize', this.resize);
    this.input.resume();
    this.draw();
    if (!this.reduceMotion) {
      this.animTimer = setInterval(() => {
        if (!this.closed && !this.output.writableNeedDrain) this.stepAnimation();
      }, 100).unref();
    }
    this.poll();
    return this.done.promise;
  }

  onClose = () => this.close();
  resize = () => { this.previous = null; this.redraw(); };

  redraw() {
    if (this.scheduled || this.closed || !this.opened) return;
    this.scheduled = setImmediate(() => { this.scheduled = undefined; this.draw(); });
  }

  draw() {
    if (this.closed) return;
    const frame = renderTerminalPet(this, this.output.columns || 64, this.output.rows || 32, this.depth);
    this.frame = frame;
    let clearOut = '';
    if (this.hadSixel && !frame.sixel) {
      clearOut = clearGraphics(this.lastGraphicsProtocol);
      this.previous = null; this.lastSixel = '';
    }
    this.hadSixel = Boolean(frame.sixel);
    if (frame.sixel) this.lastGraphicsProtocol = this.graphicsProtocol;
    const lines = frame.canvas.ansi(this.depth);
    let out = '', touchedSixel = false;
    const sx = frame.sixel;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i] !== this.previous?.[i]) {
        out += '\x1b[' + (i + 1) + ';1H' + lines[i];
        if (sx && i >= sx.y && i < sx.y + sx.rows) touchedSixel = true;
      }
    }
    this.previous = lines;
    let sixelOut = '';
    if (sx && (touchedSixel || sx.data !== this.lastSixel)) {
      sixelOut = '\x1b[' + (sx.y + 1) + ';' + (sx.x + 1) + 'H' + sx.data;
      this.lastSixel = sx.data;
    }
    const { cursor } = frame;
    const position = cursor ? '\x1b[' + (cursor.y + 1) + ';' + (cursor.x + 1) + 'H\x1b[?25h' : '\x1b[?25l';
    if (clearOut || out || sixelOut || position !== this.lastPosition) {
      this.output.write('\x1b[?25l' + clearOut + out + sixelOut + '\x1b[0m' + position);
    }
    this.lastPosition = position;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.pending?.abort();
    this.sound?.stop();
    clearInterval(this.animTimer);
    clearTimeout(this.pollTimer);
    clearImmediate(this.scheduled);
    if (this.opened) {
      this.output.off('resize', this.resize);
      this.input.off('keypress', this.keypress);
      this.input.off('end', this.onClose);
      try { this.input.setRawMode?.(this.wasRaw); } finally {
        this.output.write('\x1b[0m' + (this.mouse ? '\x1b[?1000l\x1b[?1006l' : '') + '\x1b[?2004l\x1b[?1049l\x1b[?25h');
        this.input.pause();
        this.input.unref?.();
      }
    }
    this.done.resolve();
  }

  setNotice(text, tone = 'sub') {
    this.notice = plain(text);
    this.noticeTone = tone;
    this.redraw();
  }

  setPose(arg) {
    if (!arg) {
      this.pose = poseCycle[(poseCycle.indexOf(this.pose) + 1) % poseCycle.length];
    } else {
      const next = poseAliases[arg.trim().toLowerCase()];
      if (!next) {
        this.setNotice('可选动作：跟随、散步、钓鱼、喝茶、听歌、伸懒腰、打盹、打滚、游泳、骑车、思考、大笑、庆祝', 'error');
        return;
      }
      this.pose = next;
    }
    if (this.pose === 'swim') this.splash = 3;
    if (this.pose === 'fish') this.facing = this.xRatio > 0.55 ? -1 : 1;
    this.setNotice('动作已切换为 · ' + poseLabels[this.pose]);
  }

  toggleMute() {
    this.muted = !this.muted;
    this.api('preferences', { muted: this.muted }).catch(() => {});
    this.setNotice(this.muted ? '桌宠声音已静音。' : '桌宠声音已开启。');
  }

  enterRelay(prefill = '') {
    this.purePet = false;
    this.tab = 'chat';
    this.relayMode = true;
    const text = prefill || [...this.rows].reverse().find(r => r.kind === 'chat' && r.answer)?.answer || '';
    this.editor = { text, caret: text.length };
    this.setNotice(text ? '请确认要转达给主会话的内容，按 Enter 发送，Esc 取消。' : '写下要转达给主会话的内容，按 Enter 发送。');
  }

  async openSelectedTool() {
    const item = this.tools()[this.toolIndex];
    if (!item || !this.state?.session) return;
    try {
      const q = new URLSearchParams({ session: this.state.session, index: String(item.index) });
      const data = await (await this.api('log?' + q)).json();
      const title = item.name + (item.pending ? ' · 进行中' : item.failed ? ' · 失败' : ' · 完成');
      this.viewer = { title, lines: [data.target, data.output].filter(Boolean).join('\n\n').split('\n'), scroll: 0 };
      this.redraw();
    } catch (error) {
      this.setNotice(error.message, 'error');
    }
  }

  async attachImage(rawPath) {
    const cleaned = unquotePath(rawPath.trim());
    if (!cleaned) { this.attachment = null; this.setNotice('已清除图片附件。'); return; }
    const base = this.state?.cwd || process.cwd();
    const full = resolve(base, cleaned);
    const mediaType = mimeByExt[extname(full).toLowerCase()];
    if (!mediaType) { this.setNotice('仅支持 PNG、JPEG、WebP 或 GIF 图片。', 'error'); return; }
    try {
      const info = await stat(full);
      if (!info.isFile() || info.size > 4 * 1024 * 1024) { this.setNotice('请选择 4 MB 以内的图片文件。', 'error'); return; }
      const data = (await readFile(full)).toString('base64');
      this.attachment = { name: cleaned, mediaType, data };
      this.relayMode = false;
      this.setNotice('已附加图片 · ' + cleaned);
    } catch (error) {
      this.setNotice('无法读取图片 · ' + error.message, 'error');
    }
  }

  async dispatchSlash(text) {
    if (text === '/') {
      this.setNotice(petCommands.map(c => c.label + '  ' + c.detail).join('\n'));
      return true;
    }
    const parsed = commandParts(text);
    if (!parsed) return false;
    const cmd = findCommand(petCommands, parsed.name);
    if (!cmd) {
      this.setNotice('未知命令 /' + parsed.name + '，输入 / 查看可用命令。', 'error');
      return true;
    }
    const { args } = parsed;
    switch (cmd.name) {
      case 'pet': this.tickle(); break;
      case 'pure': this.purePet = !this.purePet; this.redraw(); break;
      case 'pose': this.setPose(args); break;
      case 'progress': this.tab = 'progress'; this.scroll = 0; this.notice = ''; this.redraw(); break;
      case 'chat': this.tab = 'chat'; this.scroll = 0; this.notice = ''; this.redraw(); break;
      case 'explain': await this.sendChat(explainPrompt); break;
      case 'relay': this.enterRelay(args); break;
      case 'img': await this.attachImage(args); break;
      case 'mute': this.toggleMute(); break;
      case 'theme':
        this.theme = this.theme === 'ink' ? 'cream' : 'ink';
        this.previous = null; this.lastSixel = '';
        this.setNotice('外观已切换为 · ' + themes[this.theme].label);
        break;
      case 'hd':
        if (!this.sixelProbe.supported) {
          this.setNotice('当前终端未检测到 Sixel / Kitty / iTerm2 高清图像协议，继续使用 Unicode 像素模式。');
        } else {
          this.hd = !this.hd;
          this.previous = null; this.lastSixel = '';
          const proto = this.sixelProbe.protocol.toUpperCase();
          this.setNotice(this.hd ? '已开启 ' + proto + ' 原生高清像素。' : '已切换为 Unicode 像素模式。');
        }
        break;
      case 'help':
        this.viewer = {
          title: '奶蛙桌宠 · 全部命令',
          lines: [
            ...petCommands.map(c => c.label.padEnd(11) + c.title + ' · ' + c.description),
            '',
            '鼠标点奶蛙摸摸头，点池塘其他位置可叫它走过去。',
            '直接输入文字按 Enter 即可聊天，Esc 停止回复或退出。',
          ],
          scroll: 0,
        };
        this.redraw();
        break;
      case 'exit': this.close(); break;
    }
    return true;
  }

  async sendChat(text) {
    if (!this.state?.session) { this.setNotice('尚未连接到主工作台。', 'error'); return; }
    const id = randomUUID();
    const targetScope = this.scope;
    const body = { session: this.state.session, model: this.state.model, id, text };
    if (this.attachment) body.image = this.attachment;
    const controller = new AbortController();
    this.pending = controller;
    this.streaming = '';
    this.notice = '';
    this.tab = 'chat';
    this.scroll = 0;
    this.redraw();
    try {
      const response = await this.api('chat', body, controller.signal);
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '', row;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += value;
        let nl;
        while ((nl = buffer.indexOf('\n')) >= 0) {
          const event = JSON.parse(buffer.slice(0, nl));
          buffer = buffer.slice(nl + 1);
          if (event.error) throw new Error(event.error);
          if (event.done) row = event.done;
          if (event.delta && this.pending === controller) { this.streaming += event.delta; this.redraw(); }
        }
      }
      if (!row) throw new Error('连接已中断。');
      if (this.pending === controller && this.scope === targetScope) {
        this.rows.push(row);
        this.editor = emptyEditor();
        this.attachment = null;
        this.celebrateUntil = Date.now() + 1800;
        this.hop = 1.4;
        this.hopVel = 0.35;
      }
    } catch (error) {
      if (this.pending === controller && this.scope === targetScope) {
        this.setNotice(controller.signal.aborted ? '已停止回复。' : error.message, controller.signal.aborted ? 'sub' : 'error');
      }
    } finally {
      if (this.pending === controller) { this.pending = null; this.streaming = ''; this.redraw(); }
    }
  }

  async submit() {
    if (this.pending) return;
    if (this.tab === 'progress' && !this.editor.text.trim()) { await this.openSelectedTool(); return; }
    const text = this.editor.text.trim();
    if (!text && !this.attachment) return;
    if (!this.relayMode && text.startsWith('/')) {
      this.editor = emptyEditor();
      this.dismissed = undefined;
      await this.dispatchSlash(text);
      return;
    }
    const direct = /^(?:奶蛙[，, ]*)?(?:请)?(?:告诉|转达给|发给)主会话[：:,，]\s*([\s\S]+)$/u.exec(text);
    if (!this.relayMode && direct) { this.enterRelay(direct[1]); return; }
    if (!this.relayMode && /^(?:奶蛙[，, ]*)?(?:请)?把(?:刚才|上面|上一条)的?(?:建议|回复|回答)(?:转达给?|发给)主会话[。！!]?$/u.test(text)) {
      const latest = [...this.rows].reverse().find(r => r.kind === 'chat' && r.answer)?.answer;
      if (latest) this.enterRelay(latest);
      else this.setNotice('还没有可转达的回复。', 'error');
      return;
    }
    if (this.relayMode) {
      if (!this.state?.session) { this.setNotice('尚未连接到主工作台。', 'error'); return; }
      const id = randomUUID();
      const targetScope = this.scope;
      try {
        const row = await (await this.api('relay', { session: this.state.session, model: this.state.model, id, text })).json();
        if (this.scope === targetScope) {
          this.rows.push(row);
          this.editor = emptyEditor();
          this.relayMode = false;
          this.scroll = 0;
          this.setNotice(row.answer);
        }
      } catch (error) { this.setNotice(error.message, 'error'); }
      return;
    }
    await this.sendChat(text);
  }

  scrollBy(delta) {
    const max = this.frame?.maxScroll || 0;
    const clamp = n => Math.max(0, Math.min(max, n));
    if (this.viewer) this.viewer.scroll = clamp(this.viewer.scroll + delta);
    else if (this.tab === 'progress') {
      const items = this.tools();
      this.toolIndex = Math.max(0, Math.min(Math.max(0, items.length - 1), this.toolIndex + (delta > 0 ? 1 : -1)));
    } else this.scroll = clamp(this.scroll - delta);
    this.redraw();
  }

  handleMouseClick(col, row) {
    if (this.viewer) return;
    if (this.frame && row >= this.frame.stageTop && row < this.frame.stageBottom) {
      const cols = this.output.columns || 58;
      const ratio = Math.max(0.22, Math.min(0.78, col / Math.max(1, cols)));
      if (Math.abs(ratio - this.xRatio) < 0.16) this.tickle();
      else { this.targetX = ratio; this.redraw(); }
    }
  }

  mouseKey(ch, key) {
    if (!this.mouse) return false;
    const sequence = key.sequence ?? '';
    if (!this.mouseReading) {
      if (sequence === '\x1b[<') { this.mouseReading = 'sgr'; this.mouseText = ''; return true; }
      if (sequence === '\x1b[M') { this.mouseReading = 'x10'; this.mouseText = ''; return true; }
      return false;
    }
    if (this.mouseReading === 'x10') {
      this.mouseText += ch ?? sequence;
      if (this.mouseText.length < 3) return true;
      const button = this.mouseText.charCodeAt(0) - 32;
      this.mouseReading = undefined;
      if (button === 64 || button === 65) this.scrollBy(button === 64 ? -3 : 3);
      return true;
    }
    this.mouseText += sequence;
    if (this.mouseText.length > 24) { this.mouseReading = undefined; return true; }
    if (sequence !== 'M' && sequence !== 'm') return true;
    const [button, col, row] = this.mouseText.slice(0, -1).split(';').map(Number);
    const pressed = sequence === 'M';
    this.mouseReading = undefined;
    if (pressed && (button & 64) === 64 && (button & 3) <= 1) this.scrollBy((button & 3) === 0 ? -3 : 3);
    else if (pressed && button === 0) this.handleMouseClick((col || 1) - 1, (row || 1) - 1);
    return true;
  }

  insert(value) {
    const f = this.editor;
    const safe = plain(value.replace(/\r\n?/g, '\n')).replaceAll('\t', '    ');
    f.text = f.text.slice(0, f.caret) + safe + f.text.slice(f.caret);
    f.caret += safe.length;
    this.dismissed = undefined;
    this.redraw();
  }

  keypress = (ch, key = {}) => {
    if (this.closed) return;
    const { name, ctrl, meta } = key;
    if (name === 'paste-start') { this.paste = ''; return; }
    if (this.paste !== undefined) {
      if (name === 'paste-end') {
        const value = this.paste; this.paste = undefined;
        if (!this.viewer && !this.purePet && !this.pending) this.insert(value);
      } else if (ch) this.paste += ch;
      return;
    }
    if (this.sixelProbe.consume(ch, key)) return;
    if (this.mouseKey(ch, key)) return;
    if (ctrl && name === 'c') { this.close(); return; }
    if (this.viewer) {
      if (['escape', 'backspace', 'return'].includes(name)) { this.viewer = null; this.redraw(); }
      else if (['up', 'down', 'pageup', 'pagedown'].includes(name)) {
        const step = name.startsWith('page') ? this.frame?.page || 5 : 1;
        this.scrollBy(['up', 'pageup'].includes(name) ? -step : step);
      }
      return;
    }
    if (this.purePet) {
      if (name === 'space') { this.tickle(); return; }
      if (name === 'left') { this.facing = -1; this.xRatio = Math.max(0.22, this.xRatio - 0.06); this.hop = 0.8; this.hopVel = 0.25; this.redraw(); return; }
      if (name === 'right') { this.facing = 1; this.xRatio = Math.min(0.78, this.xRatio + 0.06); this.hop = 0.8; this.hopVel = 0.25; this.redraw(); return; }
      if (name === 'escape' || name === 'return') { this.purePet = false; this.redraw(); return; }
      return;
    }
    const menu = this.menu;
    if (menu) {
      if (name === 'escape') { this.dismissed = this.editor.text; this.redraw(); return; }
      if (name === 'up' || name === 'down') {
        this.menuIndex = Math.max(0, Math.min(menu.items.length - 1, menu.index + (name === 'up' ? -1 : 1)));
        this.redraw(); return;
      }
      const selected = menu.items[menu.index];
      if (name === 'tab') {
        if (selected) { const text = selected.label + ' '; this.editor = { text, caret: text.length }; }
        this.redraw(); return;
      }
      if (name === 'return') {
        if (selected) this.editor = { text: selected.label, caret: selected.label.length };
        this.submit(); return;
      }
    }
    if (name === 'escape') {
      if (this.pending) this.pending.abort();
      else if (this.relayMode) { this.relayMode = false; this.notice = ''; this.redraw(); }
      else if (this.tab === 'progress') { this.tab = 'chat'; this.redraw(); }
      else this.close();
      return;
    }
    if (name === 'pageup' || name === 'pagedown') {
      this.scrollBy((name === 'pageup' ? -1 : 1) * (this.frame?.page || 5));
      return;
    }
    if (name === 'end' && this.tab === 'chat' && this.scroll > 0) { this.scroll = 0; this.redraw(); return; }
    if (this.tab === 'progress' && !this.editor.text) {
      if (name === 'up' || name === 'down') {
        const items = this.tools();
        this.toolIndex = Math.max(0, Math.min(Math.max(0, items.length - 1), this.toolIndex + (name === 'up' ? -1 : 1)));
        this.redraw(); return;
      }
      if (name === 'return') { this.openSelectedTool(); return; }
    }
    if (this.pending) return;
    const f = this.editor;
    if (name === 'return') { this.submit(); return; }
    if (name === 'enter' || (ctrl && name === 'j')) { this.insert('\n'); return; }
    if (name === 'home') f.caret = f.text.slice(0, f.caret).lastIndexOf('\n') + 1;
    else if (name === 'end') {
      const eol = f.text.indexOf('\n', f.caret);
      f.caret = eol < 0 ? f.text.length : eol;
    } else if (['left', 'right', 'backspace', 'delete'].includes(name)) {
      const before = name === 'left' || name === 'backspace';
      const cluster = segmenter.segment(f.text).containing(before ? f.caret - 1 : f.caret);
      if (cluster) {
        const end = cluster.index + cluster.segment.length;
        if (name === 'backspace' || name === 'delete') {
          f.text = f.text.slice(0, cluster.index) + f.text.slice(end);
          f.caret = cluster.index;
        } else f.caret = before ? cluster.index : end;
      }
      this.dismissed = undefined;
    } else if (ch && !ctrl && !meta && name !== 'tab') { this.insert(ch); return; }
    this.redraw();
  };
}

export async function runPetTerminal(ticketPath) {
  let ticket;
  try {
    ticket = JSON.parse(await readFile(ticketPath, 'utf8'));
  } finally {
    await unlink(ticketPath).catch(() => {});
  }
  const soundEnabled = process.env.NAIWA_SOUND !== '0';
  const app = new TerminalPetApp({
    origin: ticket.origin, token: ticket.token, theme: ticket.theme, soundEnabled,
  });
  try {
    await app.open();
  } finally {
    if (ticket.launcher) await unlink(ticket.launcher).catch(() => {});
  }
}
