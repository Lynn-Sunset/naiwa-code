import { emitKeypressEvents } from 'node:readline';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, sep } from 'node:path';
import { plain, toolTarget } from '../terminal.mjs';
import { builtins, commandParts, filterOptions, findCommand } from '../commands.mjs';
import { userText } from '../session-history.mjs';
import { editorLayout, glyphWidth, segmenter } from './cells.mjs';
import { appendItemRows, renderScreen, starters } from './screen.mjs';
import { filmInterval, filmLength, filmStart, nextFilm } from './film.mjs';
import { clearGraphics, GraphicsProbe, graphicsQuery } from './portrait.mjs';
import { PathBrowser, insertMention, mentionAt } from './path-picker.mjs';

const emptyEditor = () => ({ text: '', caret: 0 });
const clock = time => new Date(time ?? Date.now()).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const textBlocks = (message, separator = '\n') => (message?.content || []).filter(b => b.type === 'text').map(b => plain(b.text)).join(separator);

function readPreferences(path) {
  try {
    const prefs = JSON.parse(readFileSync(path, 'utf8'));
    if (prefs && typeof prefs === 'object' && !Array.isArray(prefs)) return prefs;
  } catch { /* First launch or unreadable preferences. */ }
  return {};
}

export class Workbench {
  constructor({ cwd, model, preferences, onInterrupt, input = process.stdin, output = process.stderr }) {
    Object.assign(this, { cwd, model, preferences, onInterrupt, input, output });
    this.projectRoot = cwd;
    this.queue = [];
    this.recent = [cwd];
    const saved = readPreferences(preferences);
    this.petPrefs = { pose: 'auto', muted: false, x: 0.5, ...saved.pet };
    this.petCompletions = 0;
    this.theme = saved.theme === 'cream' ? 'cream' : 'ink';
    if (Array.isArray(saved.recent)) this.recent = [...new Set([cwd, ...saved.recent.filter(p => typeof p === 'string')])].slice(0, 12);
    this.tick = filmStart(saved.nextFilm);
    this.portraitTick = 0;
    this.hasScreened = false;
    const detectedDepth = process.env.NO_COLOR ? 1 : (output.getColorDepth?.() ?? 24);
    const forceTrueColor = !process.env.NO_COLOR && process.env.TERM !== 'dumb' &&
      (/truecolor|24bit/i.test(process.env.COLORTERM || '') || Boolean(process.env.WT_SESSION || process.env.WSL_DISTRO_NAME));
    this.depth = forceTrueColor ? Math.max(detectedDepth, 24) : detectedDepth;
    this.reduceMotion = process.env.NAIWA_REDUCE_MOTION === '1';
    this.editor = emptyEditor();
    this.commands = builtins;
    this.menuIndex = 0;
    this.requests = [];
    this.items = [];
    this.calls = new Map();
    this.history = [];
    this.phase = 'starting';
    this.turns = this.tools = this.scroll = this.helpScroll = 0;
    this.pick = this.historyIndex = -1;
    this.mouseReading = undefined;
    this.mouseText = '';
    this.mouse = process.env.NAIWA_MOUSE !== '0';
    this.help = this.expanded = this.closed = this.cinema = false;
    this.hd = process.env.NAIWA_SIXEL !== '0' && process.env.NAIWA_GRAPHICS !== '0';
    this.railPose = saved.railPose || 'auto';
    this.sixelProbe = new GraphicsProbe(() => { this.previous = null; this.lastSixel = ''; this.redraw(); });
    this.lastSixel = '';
    this.hadSixel = false;
    this.lastGraphicsProtocol = '';
  }

  get graphicsProtocol() { return this.hd && this.depth > 1 ? this.sixelProbe.protocol : ''; }
  get sixelReady() { return Boolean(this.graphicsProtocol); }
  get cellW() { return this.sixelProbe.cellW; }
  get cellH() { return this.sixelProbe.cellH; }

  get request() { return this.requests[0]; }
  get screening() {
    return this.running && !this.closed && !this.stopping && !this.request && !this.help &&
      !this.viewer && !this.browser && !this.picker && ['preparing', 'thinking', 'tool'].includes(this.phase);
  }
  get field() { return this.request?.editor ?? (this.browser?.modal ? this.browser.editor : this.picker?.editor ?? this.editor); }
  get queueSize() { return this.queue.filter(item => !item.session || item.session === this.sessionId).length; }

  get menu() {
    if (this.request || this.help || this.viewer) return null;
    if (this.browser) return this.browser.view();
    const picker = this.picker;
    const input = this.editor.text;
    if (!picker && (!(this.takeTask || this.phase === 'starting') || !/^\/[^\s/]*$/u.test(input) || this.dismissed === input)) return null;
    const query = picker ? picker.editor.text : input.slice(1);
    const items = filterOptions(picker?.items ?? this.commands, query);
    if (query !== this.menuQuery) {
      this.menuQuery = query;
      this.menuIndex = 0;
    }
    this.menuIndex = Math.min(this.menuIndex, Math.max(0, items.length - 1));
    return { title: picker?.title ?? '斜杠命令', items, index: this.menuIndex, picker: Boolean(picker) };
  }

  choose(title, items, initial) {
    if (this.closed || !items.length) return Promise.resolve(null);
    this.closeBrowser();
    this.menuQuery = '';
    this.menuIndex = Math.max(0, items.findIndex(item => item.value === initial));
    return new Promise(resolve => {
      this.picker = { title, items, editor: emptyEditor(), resolve };
      this.redraw();
    });
  }

  endPicker(value) {
    const picker = this.picker;
    this.picker = null;
    this.menuQuery = undefined;
    this.menuIndex = 0;
    picker?.resolve(value);
    this.redraw();
  }

  changeWorkingDirectory(directory) {
    if (directory === this.cwd) return;
    this.cwd = directory;
    this.recent = [...new Set([directory, ...this.recent])].slice(0, 12);
    this.savePreferences({ recent: this.recent });
    if (this.browser && !this.browser.modal) { this.closeBrowser(); this.syncPaths(); }
    this.redraw();
  }

  browseDirectory() {
    if (this.closed) return Promise.resolve(null);
    this.closeBrowser();
    return new Promise(resolve => {
      this.browser = new PathBrowser('directory', this.cwd, this.recent, () => this.redraw());
      this.browser.modal = true;
      this.browser.resolve = resolve;
      this.browser.update('');
    });
  }

  closeBrowser(value = null) {
    const browser = this.browser;
    this.browser = null;
    browser?.close();
    browser?.resolve?.(value);
    if (browser) this.redraw();
  }

  syncPaths() {
    if (this.request || this.picker || this.viewer || this.help) return;
    if (this.browser?.modal) { this.browser.update(this.field.text); return; }
    const f = this.editor;
    const cd = f.caret === f.text.length && /^\/(?:cd|目录)[ \t]+([^\n]*)$/iu.exec(f.text);
    const token = !f.text.startsWith('/') && mentionAt(f);
    const kind = cd ? 'directory' : token ? 'file' : null;
    if (!kind || this.dismissed === f.text) { this.closeBrowser(); return; }
    if (this.browser?.kind !== kind) {
      this.closeBrowser();
      this.browser = new PathBrowser(kind, this.cwd, this.recent, () => this.redraw());
    }
    this.browser.token = token;
    this.browser.update(cd ? cd[1] : token.query);
  }

  pathKey(name) {
    const b = this.browser;
    const directPath = b.kind === 'directory' && !b.modal && b.query.trim() && !b.moved;
    if ((name === 'tab' || name === 'return' && !directPath) && b.message === '正在读取…') {
      const revision = b.revision;
      b.ready.then(() => {
        if (this.browser === b && revision === b.revision && !this.request && !this.help) this.pathKey(name);
      });
      return true;
    }
    const item = b.items[b.index];
    if (name === 'escape') { this.dismissed = this.editor.text; this.closeBrowser(); }
    else if (['up', 'down', 'pageup', 'pagedown'].includes(name)) {
      const step = name.startsWith('page') ? this.frame?.page || 5 : 1;
      b.select(b.index + (['up', 'pageup'].includes(name) ? -step : step));
    } else if (name === 'tab' || name === 'return') {
      if (b.kind === 'file') {
        if (item) { insertMention(this.editor, b.token, item.value); this.closeBrowser(); }
      } else if (name === 'tab' && item) {
        const value = item.value.endsWith(sep) ? item.value : item.value + sep;
        const field = this.field;
        field.text = (b.modal ? '' : '/cd ') + value;
        field.caret = field.text.length;
        this.syncPaths();
      } else if (name === 'return') {
        const raw = b.query.trim();
        const selected = b.moved || !raw || b.modal && (item?.kind === 'self' ||
          !/[\\/"']/u.test(raw) && raw !== '-' && item?.kind === 'child');
        const target = selected ? item?.value : raw;
        if (b.modal) this.closeBrowser(target || null);
        else {
          this.closeBrowser();
          if (target) this.editor = { text: '/cd ' + target, caret: 4 + target.length };
          this.submit();
        }
      }
    } else return false;
    this.redraw();
    return true;
  }

  showDocument(title, lines) {
    if (this.closed) return Promise.resolve();
    this.closeBrowser();
    return new Promise(resolve => { this.viewer = { title: plain(title), lines, scroll: 0, resolve }; this.redraw(); });
  }

  closeDocument() {
    const viewer = this.viewer;
    this.viewer = null;
    viewer?.resolve();
    this.redraw();
  }

  open() {
    this.wasRaw = Boolean(this.input.isRaw);
    const probe = this.depth > 1 && process.env.NAIWA_SIXEL !== '0' && process.env.NAIWA_GRAPHICS !== '0' ? graphicsQuery : '';
    this.output.write('\x1b[?1049h\x1b[?25l\x1b[?2004h' + (this.mouse ? '\x1b[?1000h\x1b[?1006h' : '') + probe);
    this.opened = true;
    emitKeypressEvents(this.input);
    this.input.setRawMode(true);
    this.input.on('keypress', this.keypress);
    this.input.once('end', this.onInterrupt);
    this.output.on('resize', this.resize);
    this.input.resume();
    this.draw();
  }

  resize = () => { this.previous = null; this.redraw(); };

  redraw() {
    if (this.scheduled || this.closed || !this.opened) return;
    this.scheduled = setImmediate(() => { this.scheduled = undefined; this.draw(); });
  }

  draw() {
    if (this.closed) return;
    const frame = renderScreen(this, this.output.columns || 80, this.output.rows || 24, this.depth);
    this.frame = frame;
    if (frame.filmVisible && !this.hasScreened) {
      this.hasScreened = true;
      this.savePreferences({ nextFilm: nextFilm(this.tick).id });
    }
    if (frame.filmVisible && !this.reduceMotion && !this.animation) {
      this.animation = setInterval(() => {
        if (this.screening && !this.output.writableNeedDrain) {
          this.tick = (this.tick + 1) % filmLength;
          this.redraw();
        }
      }, filmInterval).unref();
    } else if ((!frame.filmVisible || this.reduceMotion) && this.animation) {
      clearInterval(this.animation);
      this.animation = null;
    }
    if (frame.portraitVisible && !this.reduceMotion && !this.portraitAnimation) {
      this.portraitAnimation = setInterval(() => {
        if (!this.closed && this.frame?.portraitVisible && !this.output.writableNeedDrain) {
          this.portraitTick++;
          this.redraw();
        }
      }, 180).unref();
    } else if ((!frame.portraitVisible || this.reduceMotion) && this.portraitAnimation) {
      clearInterval(this.portraitAnimation);
      this.portraitAnimation = null;
    }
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
    this.takeTask?.(null);
    this.closeBrowser();
    this.closeDocument();
    this.endPicker(null);
    for (const req of [...this.requests]) this.settle(req, null);
    clearInterval(this.animation);
    clearInterval(this.portraitAnimation);
    clearImmediate(this.scheduled);
    if (!this.opened) return;
    this.output.off('resize', this.resize);
    this.input.off('keypress', this.keypress);
    this.input.off('end', this.onInterrupt);
    try { this.input.setRawMode(this.wasRaw); } finally {
      const receipt = this.sessionId ? 'Naiwa Code · 会话 ' + plain(this.sessionId) + '\r\n' : '';
      this.output.write('\x1b[0m' + (this.mouse ? '\x1b[?1000l\x1b[?1006l' : '') + '\x1b[?2004l\x1b[?1049l\x1b[?25h' + receipt);
      this.input.pause();
      this.input.unref?.();
    }
  }

  setSession(id, resumed = false, events = []) {
    for (const item of this.queue) item.session ??= id;
    this.closeBrowser();
    this.sessionId = id;
    this.items = [];
    this.calls.clear();
    this.history = [];
    this.historyIndex = this.pick = -1;
    this.turns = this.tools = this.scroll = 0;
    this.phase = 'idle';
    this.cache = null;
    this.dirtyFrom = 0;
    this.lastAssistant = '';
    if (resumed) {
      for (const event of events) {
        const text = userText(event);
        if (text) {
          this.items.push({ kind: 'user', text, time: clock(event.time) });
          this.history.push(text);
          this.turns++;
        } else this.notify({ method: 'session.event', params: { sessionId: id, event } });
      }
      for (const tool of this.calls.values()) {
        tool.pending = false;
        tool.failed = true;
        tool.output = '记录中没有此工具的完成结果。';
      }
      this.calls.clear();
      this.phase = 'idle';
    }
    this.redraw();
  }

  transcript(columns) {
    let cache = this.cache;
    if (!cache || cache.columns !== columns || cache.expanded !== this.expanded) {
      cache = this.cache = { columns, expanded: this.expanded, starts: [], rows: [] };
      this.dirtyFrom = 0;
    }
    const from = Math.min(this.dirtyFrom ?? 0, cache.starts.length);
    if (from < cache.starts.length || from < this.items.length) {
      if (from < cache.starts.length) {
        cache.rows.length = cache.starts[from];
        cache.starts.length = from;
      }
      for (let i = from; i < this.items.length; i++) {
        cache.starts.push(cache.rows.length);
        if (i > 0) cache.rows.push({ text: '', tone: 'text', indent: 0 });
        appendItemRows(cache.rows, this.items[i], columns, this.expanded);
      }
      this.dirtyFrom = this.items.length;
    }
    return cache.rows;
  }

  changed(from = this.items.length - 1) {
    const start = Math.max(0, from);
    this.dirtyFrom = Math.min(this.dirtyFrom ?? 0, start);
    if (this.cache && this.scroll > 0) {
      const prevLen = this.cache.rows.length;
      const delta = this.transcript(this.cache.columns).length - prevLen;
      this.scroll = Math.max(0, this.scroll + delta);
    }
    this.redraw();
  }

  note(text, kind = 'note') { this.items.push({ kind, text: plain(text) }); this.changed(); }

  startTurn(text, stop) {
    this.running = true;
    this.stopCurrent = stop;
    this.stopping = false;
    this.items.push({ kind: 'user', text: plain(text), time: clock() });
    this.turns++;
    this.lastAssistant = '';
    this.phase = 'preparing';
    this.scroll = 0;
    this.changed();
  }

  notify = ({ method, params }) => {
    if (method !== 'session.event' || this.closed) return;
    const { type, data } = params.event;
    let dirtyAt = this.items.length;
    if (type === 'assistant/message' && params.sessionId === this.sessionId) {
      const text = textBlocks(data.message, '');
      if (!text) return;
      this.lastAssistant = text;
      this.items.push({ kind: 'assistant', text, time: clock(params.event.time) });
    } else if (type === 'tool/call') {
      const tool = { kind: 'tool', name: plain(data.name), target: toolTarget(data.arguments), pending: true, _index: this.items.length };
      this.items.push(tool);
      this.calls.set(params.sessionId + '/' + data.callId, tool);
      this.tools++;
      this.phase = 'tool';
    } else if (type === 'tool/result') {
      const id = params.sessionId + '/' + data.message.toolCallId;
      const item = this.calls.get(id);
      if (!item) return;
      this.calls.delete(id);
      item.pending = false;
      item.output = [data.error?.reason, textBlocks(data.message)].filter(Boolean).map(plain).join('\n');
      if (item.name === 'read' && !data.message.isError) {
        const file = /^<path>[^\n]*<\/path>\n<type>file<\/type>\n<content>\n([\s\S]*)\n<\/content>$/u.exec(item.output);
        if (file) item.output = file[1];
      }
      item.failed = Boolean(data.error || data.message.isError ||
        (['pwsh', 'bash'].includes(item.name) && /\[exit code: (?!0\])-?\d+\]\s*$/i.test(item.output)));
      this.phase = this.calls.size ? 'tool' : 'thinking';
      dirtyAt = item._index ?? 0;
    } else return;
    this.changed(dirtyAt);
  };

  finish(text, diagnostic, stopped = false) {
    if (this.closed) return;
    this.running = this.stopping = false;
    this.stopCurrent = null;
    let dirtyAt = this.items.length;
    const answer = plain(text);
    if (answer && !diagnostic && !stopped) this.petCompletions++;
    if (answer && this.lastAssistant !== answer) this.items.push({ kind: 'assistant', text: answer, time: clock() });
    for (const item of this.calls.values()) {
      item.pending = false;
      item.failed = true;
      item.output = '本轮结束时尚未收到工具结果。';
      dirtyAt = Math.min(dirtyAt, item._index ?? 0);
    }
    this.calls.clear();
    if (diagnostic) this.note(diagnostic, 'error');
    if (stopped) this.note('已停止本轮');
    this.phase = diagnostic ? 'error' : stopped ? 'stopped' : 'done';
    this.cinema = false;
    this.changed(dirtyAt);
  }

  receivePet(instruction, session) {
    if (this.closed || session !== this.sessionId) throw new Error('工作台会话已切换。');
    const text = '桌宠转达：\n' + instruction;
    if (!this.takeTask) {
      this.queue.push({ text, session });
      this.redraw();
      return true;
    }
    const take = this.takeTask;
    this.takeTask = null;
    this.history.push(text);
    take(text);
    this.redraw();
    return false;
  }

  readTask() {
    if (this.closed) return Promise.resolve(null);
    const index = this.queue.findIndex(item => !item.session || item.session === this.sessionId);
    if (index >= 0) {
      const { text } = this.queue.splice(index, 1)[0];
      if (this.history.at(-1) !== text) this.history.push(text);
      this.redraw();
      return Promise.resolve(text);
    }
    this.redraw();
    return new Promise(resolve => { this.takeTask = resolve; });
  }

  ask(prompt, signal, kind = 'question', details) {
    if (this.closed || signal?.aborted) return Promise.resolve(null);
    return new Promise(resolve => {
      const target = details?.callId && this.calls.get(details.sessionId + '/' + details.callId)?.target;
      const text = target ? target + '\n\n' + plain(prompt).trim() : plain(prompt);
      const req = { kind, prompt: text, editor: emptyEditor(), choice: 0, scroll: 0, resolve, signal };
      req.abort = () => this.settle(req, null);
      signal?.addEventListener('abort', req.abort, { once: true });
      this.requests.push(req);
      this.help = false;
      this.redraw();
    });
  }

  settle(req, value) {
    const at = this.requests.indexOf(req);
    if (at < 0) return;
    this.requests.splice(at, 1);
    req.signal?.removeEventListener('abort', req.abort);
    req.resolve(value);
    this.redraw();
  }

  toggleTheme() {
    this.theme = this.theme === 'ink' ? 'cream' : 'ink';
    this.savePreferences({ theme: this.theme });
    this.previous = null; this.lastSixel = '';
    this.redraw();
  }

  setRailPose(pose) {
    this.railPose = pose || 'auto';
    this.savePreferences({ railPose: this.railPose });
    this.lastSixel = '';
    this.redraw();
  }

  toggleHd() {
    if (!this.sixelProbe.supported) {
      this.note('当前终端未检测到 Sixel / Kitty / iTerm2 高清图像协议，继续使用 Unicode 像素模式。');
      return;
    }
    this.hd = !this.hd;
    this.previous = null; this.lastSixel = '';
    const proto = this.sixelProbe.protocol.toUpperCase();
    this.note(this.hd ? '已开启 ' + proto + ' 原生高清像素。' : '已切换为 Unicode 像素模式。');
    this.redraw();
  }

  controlFilm(arg = '') {
    if (!this.screening) {
      this.note('当前没有运行中的任务，等待结果时会自动播放像素短片（或按 F3 / F5）。');
      return;
    }
    if (/^(zoom|big|small|放大|缩小)$/i.test(arg.trim())) {
      this.cinema = !this.cinema;
      this.previous = null; this.lastSixel = '';
      this.redraw();
      return;
    }
    const target = nextFilm(this.tick);
    this.tick = target.start;
    this.savePreferences({ nextFilm: nextFilm(this.tick).id });
    this.lastSixel = '';
    this.redraw();
  }

  stopCurrentTurn() {
    if (!this.stopCurrent || this.stopping) return false;
    this.stopping = true;
    this.stopCurrent();
    this.redraw();
    return true;
  }

  savePreferences(changes) {
    const temp = this.preferences + '.' + randomUUID() + '.tmp';
    try {
      mkdirSync(dirname(this.preferences), { recursive: true });
      const updated = { theme: this.theme, recent: this.recent, ...readPreferences(this.preferences), ...changes };
      writeFileSync(temp, JSON.stringify(updated), { flag: 'wx', mode: 0o600 });
      renameSync(temp, this.preferences);
    } catch {
      try { unlinkSync(temp); } catch { /* No temporary file was created. */ }
      this.note('无法保存外观和最近目录设置。');
    }
    this.redraw();
  }

  scrollBy(delta) {
    const { request } = this;
    const max = this.frame?.maxScroll || 0;
    const clamp = n => Math.max(0, Math.min(max, n));
    if (request) request.scroll = clamp(request.scroll + delta);
    else if (this.viewer) this.viewer.scroll = clamp(this.viewer.scroll + delta);
    else if (this.help) this.helpScroll = clamp(this.helpScroll + delta);
    else this.scroll = clamp(this.scroll - delta);
    this.redraw();
  }

  // readline reports SGR and X10 mouse frames as a burst of single keypresses.
  // Consume the whole frame so no fragment reaches the draft, and use the wheel
  // to scroll whatever pane is on screen.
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
    const [button] = this.mouseText.slice(0, -1).split(';').map(Number);
    const pressed = sequence === 'M';
    this.mouseReading = undefined;
    if (pressed && (button & 64) === 64 && (button & 3) <= 1) this.scrollBy((button & 3) === 0 ? -3 : 3);
    return true;
  }

  insert(value) {
    const f = this.field;
    const safe = plain(value.replace(/\r\n?/g, '\n')).replaceAll('\t', '    ');
    f.text = f.text.slice(0, f.caret) + safe + f.text.slice(f.caret);
    f.caret += safe.length;
    this.dismissed = undefined;
    this.pick = -1;
    this.syncPaths();
    this.redraw();
  }

  vertical(direction) {
    const f = this.field;
    const ed = editorLayout(f.text, f.caret, this.frame?.inputWidth || 60);
    const target = ed.rows[ed.row + direction];
    if (target) {
      let used = 0, offset = target.start;
      for (const { segment } of segmenter.segment(target.text)) {
        used += glyphWidth(segment);
        if (used > ed.col) break;
        offset += segment.length;
      }
      f.caret = offset;
    } else if (!this.request && this.history.length) {
      if (this.historyIndex < 0) {
        if (direction > 0) return;
        this.savedDraft = f.text;
        this.historyIndex = this.history.length;
      }
      this.historyIndex = Math.min(this.history.length, Math.max(0, this.historyIndex + direction));
      f.text = this.history[this.historyIndex] ?? this.savedDraft;
      f.caret = f.text.length;
      if (this.historyIndex === this.history.length) this.historyIndex = -1;
    }
  }

  submit() {
    if (this.request) { this.settle(this.request, this.field.text); return; }
    if (this.pick >= 0) {
      const text = starters[this.pick].task;
      this.editor = { text, caret: text.length };
      this.pick = -1;
    } else if (!this.takeTask && this.editor.text.trim()) {
      const text = this.editor.text.trim();
      const command = commandParts(text);
      const matched = command && findCommand(builtins, command.name)?.name;
      if (matched === 'pet' && this.openPet) {
        this.showPet(command.args);
      } else if (matched === 'stop') {
        if (!this.stopCurrentTurn()) this.note('当前没有正在运行的回合。');
      } else if (matched === 'film') {
        this.controlFilm(command.args);
      } else if (matched === 'hd') {
        this.toggleHd();
      } else if (matched === 'theme') {
        this.toggleTheme();
      } else {
        this.queue.push({ text, session: this.sessionId });
      }
      this.historyIndex = -1;
      this.editor = emptyEditor();
    } else if (this.takeTask && this.editor.text.trim()) {
      const text = this.editor.text.trim();
      const resolve = this.takeTask;
      this.takeTask = null;
      if (this.history.at(-1) !== text) this.history.push(text);
      this.historyIndex = -1;
      this.editor = emptyEditor();
      resolve(text);
    }
    this.redraw();
  }

  showPet(action = '') {
    this.openPet?.(action).catch(error => {
      if (!this.closed) this.note(plain(error.message), 'error');
    });
  }

  keypress = (ch, key = {}) => {
    if (this.closed) return;
    const { name, ctrl, meta, shift } = key;
    if (name === 'paste-start') { this.paste = ''; return; }
    if (this.paste !== undefined) {
      if (name === 'paste-end') {
        const value = this.paste;
        this.paste = undefined;
        if (this.request?.kind !== 'approval' && !this.help && !this.viewer) this.insert(value);
      } else if (ch) this.paste += ch;
      return;
    }
    if (this.sixelProbe.consume(ch, key)) return;
    if (this.mouseKey(ch, key)) return;
    if (ctrl && name === 'c') { this.onInterrupt(); return; }
    if (name === 'f6' && this.request?.kind !== 'secret') {
      this.showPet();
      return;
    }
    if (!this.request && this.viewer) {
      if (['escape', 'backspace', 'return'].includes(name)) this.closeDocument();
      else if (['up', 'down', 'pageup', 'pagedown', 'home', 'end'].includes(name)) {
        const step = ['home', 'end'].includes(name) ? Infinity : name.startsWith('page') ? this.frame?.page || 5 : 1;
        this.scrollBy(['up', 'pageup', 'home'].includes(name) ? -step : step);
      }
      return;
    }
    const menu = this.menu;
    if (menu?.path && this.pathKey(name)) return;
    if (menu && !menu.path) {
      if (name === 'escape') {
        if (menu.picker) this.endPicker(null);
        else this.dismissed = this.editor.text;
        this.redraw(); return;
      }
      if (['up', 'down', 'pageup', 'pagedown'].includes(name) || (menu.picker && name === 'tab')) {
        const sign = ['up', 'pageup'].includes(name) || shift ? -1 : 1;
        const step = name.startsWith('page') ? this.frame?.page || 5 : 1;
        this.menuIndex = Math.max(0, Math.min(menu.items.length - 1, menu.index + sign * step));
        this.redraw(); return;
      }
      const selected = menu.items[menu.index];
      if (name === 'tab' && !menu.picker) {
        if (selected) {
          const text = selected.label + ' ';
          this.editor = { text, caret: text.length };
          this.syncPaths();
        }
        this.redraw(); return;
      }
      if (name === 'return') {
        if (menu.picker) { if (selected) this.endPicker(selected.value); }
        else {
          if (selected) this.editor = { text: selected.label, caret: selected.label.length };
          this.submit();
        }
        return;
      }
      if (menu.picker && (name === 'enter' || ctrl && name === 'j')) return;
    }
    if (name === 'pageup' || name === 'pagedown') {
      this.scrollBy((name === 'pageup' ? -1 : 1) * (this.frame?.page || 5));
      return;
    }
    if (name === 'end' && this.scroll > 0 && !this.request && !this.picker) {
      this.scroll = 0;
      this.redraw();
      return;
    }
    const req = this.request;
    if (name === 'f2') { this.toggleTheme(); return; }
    if (req?.kind === 'approval') {
      if (name === 'escape' || name === 'n') this.settle(req, 'n');
      else if (name === 'y') this.settle(req, 'y');
      else if (name === 'return' || name === 'enter') this.settle(req, req.choice === 1 ? 'y' : 'n');
      else if (name === 'left' || name === 'up') req.choice = 0;
      else if (name === 'right' || name === 'down') req.choice = 1;
      else if (name === 'tab') req.choice = 1 - req.choice;
      this.redraw(); return;
    }
    if (name === 'escape') {
      if (req) this.settle(req, null);
      else if (!this.help && this.stopCurrent && !this.stopping) {
        this.stopping = true;
        this.stopCurrent();
      }
      this.help = false; this.pick = -1; this.redraw(); return;
    }
    if (!req && !this.picker && !this.browser?.modal && name === 'f1') { this.help = !this.help; this.helpScroll = 0; this.redraw(); return; }
    if (this.help) return;
    if (name === 'f3' && this.screening) { this.cinema = !this.cinema; this.redraw(); return; }
    if (name === 'f5' && this.screening && !this.menu) { this.tick = nextFilm(this.tick).start; this.redraw(); return; }
    if (!req && name === 'f4') { this.expanded = !this.expanded; this.redraw(); return; }
    if (!req && !this.picker && !this.editor.text && !this.items.length &&
        (name === 'tab' || (this.pick >= 0 && ['up', 'down'].includes(name)))) {
      const reverse = name === 'up' || shift;
      this.pick = (this.pick + (reverse ? -1 : 1) + starters.length) % starters.length;
      this.redraw(); return;
    }
    const f = this.field;
    if (ctrl && name === 'd' && !f.text) { this.onInterrupt(); return; }
    if (name === 'return') { this.submit(); return; }
    if (name === 'enter' || (ctrl && name === 'j')) { this.insert('\n'); return; }
    if (name === 'up' || name === 'down') this.vertical(name === 'up' ? -1 : 1);
    else if (name === 'home' || (ctrl && name === 'a')) f.caret = f.text.slice(0, f.caret).lastIndexOf('\n') + 1;
    else if (name === 'end' || (ctrl && name === 'e')) {
      const eol = f.text.indexOf('\n', f.caret);
      f.caret = eol < 0 ? f.text.length : eol;
    } else if (ctrl && name === 'u') { f.text = ''; f.caret = 0; }
    else if (['left', 'right', 'backspace', 'delete'].includes(name)) {
      const before = name === 'left' || name === 'backspace';
      const cluster = segmenter.segment(f.text).containing(before ? f.caret - 1 : f.caret);
      if (cluster) {
        const end = cluster.index + cluster.segment.length;
        if (name === 'backspace' || name === 'delete') {
          f.text = f.text.slice(0, cluster.index) + f.text.slice(end);
          f.caret = cluster.index;
        } else f.caret = before ? cluster.index : end;
      }
    } else if (ch && !ctrl && !meta && name !== 'tab') { this.insert(ch); return; }
    this.syncPaths();
    this.redraw();
  };
}
