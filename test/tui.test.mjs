import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { approval } from '../src/terminal.mjs';
import { Workbench } from '../src/tui/workbench.mjs';
import { renderTerminalPet, TerminalPetApp } from '../src/pet/terminal-pet.mjs';
import { editorLayout, themes, width } from '../src/tui/cells.mjs';
import { renderScreen, transcriptRows } from '../src/tui/screen.mjs';
import { filmInterval, filmLength, filmStart, renderFilmSixel } from '../src/tui/film.mjs';
import { builtins, filterOptions } from '../src/commands.mjs';
import { actionMotion, clearGraphics, detectGraphicsProtocol, GraphicsProbe, renderPortraitSixel, SixelProbe } from '../src/tui/portrait.mjs';

async function sample(t) {
  const root = resolve(tmpdir());
  const dir = await mkdtemp(join(root, 'naiwa-ui-'));
  t.after(() => {
    assert.equal(dirname(resolve(dir)), root);
    assert.ok(basename(dir).startsWith('naiwa-ui-'));
    return rm(dir, { recursive: true, force: true });
  });
  return new Workbench({ cwd: dir, model: 'deepseek-flash', preferences: join(dir, 'appearance.json'), onInterrupt() {} });
}

test('API key prompts mask pasted text at every terminal size and leave history and the draft intact', async t => {
  const ui = await sample(t);
  ui.setSession('secret-ui');
  ui.insert('现有草稿');
  const answer = ui.ask('OpenAI API Key', undefined, 'secret');
  ui.keypress(null, { name: 'paste-start' });
  ui.keypress('sample-secret-fixture', {});
  ui.keypress(null, { name: 'paste-end' });
  for (const [width, height] of [[110, 34], [48, 18], [24, 8]]) {
    const { canvas } = renderScreen(ui, width, height);
    const shown = canvas.grid.map(row => row.map(cell => cell.ch).join('')).join('\n');
    assert.ok(!shown.includes('sample-secret'));
    assert.ok(shown.includes('•••'));
  }
  ui.keypress('', { name: 'return' });
  assert.equal(await answer, 'sample-secret-fixture');
  assert.deepEqual(ui.history, []);
  assert.equal(ui.editor.text, '现有草稿');
  ui.close();
});

test('CJK, combined emoji, input history and an early submission survive editing', async t => {
  const ui = await sample(t);
  assert.equal(width('奶蛙👩🏽‍💻'), 6);
  assert.equal(editorLayout('奶蛙👩🏽‍💻', '奶蛙👩🏽‍💻'.length, 4).row, 1);
  ui.keypress('奶蛙👩🏽‍💻', {});
  ui.keypress('', { name: 'backspace' });
  assert.equal(ui.editor.text, '奶蛙');
  ui.keypress('', { name: 'return' });
  ui.setSession('test');
  assert.equal(await ui.readTask(), '奶蛙');
  const task = ui.readTask();
  ui.keypress('', { name: 'up' });
  ui.keypress('', { name: 'return' });
  assert.equal(await task, '奶蛙');
  ui.close();
});

test('approval defaults to rejection, ignores pasted grants and resolves overlapping questions', async t => {
  const ui = await sample(t);
  ui.setSession('session-a');
  ui.insert('保留草稿');
  const item = { sessionId: 'session-a', callId: '1', toolName: 'pwsh', reason: '运行检查' };
  ui.calls.set('session-a/1', { target: 'node --version' });
  const first = approval(ui, 'approval/request', item);
  assert.match(ui.request.prompt, /node --version/);
  ui.keypress(null, { name: 'paste-start' }); ui.keypress('y', { name: 'y' });
  ui.keypress('\r', { name: 'return' }); ui.keypress(null, { name: 'paste-end' });
  const controller = new AbortController();
  const cancelled = ui.ask('输入文字', controller.signal);
  controller.abort();
  assert.equal(await cancelled, null);
  ui.keypress('', { name: 'return' });
  assert.equal((await first).outcome, 'rejected');
  const second = approval(ui, 'approval/request', item);
  ui.keypress('', { name: 'right' }); ui.keypress('', { name: 'return' });
  assert.equal((await second).outcome, 'allowed-once');
  assert.equal(ui.editor.text, '保留草稿');
  ui.close();
});

test('theme persists and both palettes reflow without partial wide glyphs', async t => {
  const ui = await sample(t);
  ui.setSession('test');
  ui.toggleTheme();
  assert.equal(JSON.parse(await readFile(ui.preferences)).theme, 'cream');
  for (const theme of ['cream', 'ink']) {
    ui.theme = theme;
    ui.editor = { text: '奶蛙👩🏽‍💻'.repeat(30), caret: 20 };
    for (const [cols, rows] of [[108, 32], [80, 24], [42, 18], [24, 7]]) {
      const frame = renderScreen(ui, cols, rows, 24);
      for (const row of frame.canvas.grid) assert.equal(width(row.map(c => c.ch).join('')), cols);
      assert.ok(frame.cursor.x < cols && frame.cursor.y < rows);
    }
  }
  ui.close();
});

test('slash completion, picker cancellation and approval focus work in a narrow terminal', async t => {
  const ui = await sample(t);
  ui.setSession('session-current');
  const next = ui.readTask();
  ui.insert('/模');
  assert.equal(ui.menu.items[0].name, 'model');
  ui.keypress('', { name: 'tab' });
  assert.equal(ui.editor.text, '/model ');
  ui.insert('pro');
  ui.keypress('', { name: 'return' });
  assert.equal(await next, '/model pro');
  ui.insert('保留输入');
  const choice = ui.choose('切换模型', [
    { label: 'Flash', value: 'f', detail: '常用' }, { label: 'Pro', value: 'p', detail: '推理' },
  ], 'p');
  assert.equal(ui.menu.index, 1);
  const prompt = ui.ask('本次授权', undefined, 'approval');
  assert.equal(ui.menu, null);
  ui.keypress('', { name: 'escape' });
  assert.equal(await prompt, 'n');
  assert.equal(ui.menu.index, 1);
  ui.insert('缺少');
  ui.keypress('', { name: 'return' });
  const frame = renderScreen(ui, 24, 8);
  assert.match(frame.canvas.grid.map(row => row.map(cell => cell.ch).join('')).join('\n'), /没有匹配项/);
  ui.keypress('', { name: 'escape' });
  assert.equal(await choice, null);
  assert.equal(ui.editor.text, '保留输入');
  const again = ui.choose('模型', [{ label: 'Pro', detail: '推理', value: 'p' }]);
  ui.insert('推理');
  ui.keypress('', { name: 'return' });
  assert.equal(await again, 'p');
  ui.close();
});

test('workbench text and selected options remain legible on both palettes', () => {
  const luminance = color => {
    const linear = color.slice(1).match(/../g).map(pair => parseInt(pair, 16) / 255)
      .map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
    return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
  };
  for (const theme of Object.values(themes)) {
    for (const [fg, bg] of [['text', 'base'], ['brand', 'base'], ['idle', 'side'], ['idle', 'panel'],
      ['focus', 'layer'], ['sub', 'layer'], ['button', 'warn'], ['good', 'added'], ['error', 'removed']]) {
      const a = luminance(theme[fg]), b = luminance(theme[bg]);
      assert.ok((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= 4.5, theme.label + ' ' + fg + '/' + bg);
    }
  }
});

test('narrow transcripts, monochrome focus and diff pages survive resizing', async t => {
  const ui = await sample(t);
  ui.setSession('pond');
  ui.cwd = join(ui.cwd, '带空格的 很长目录', 'src', '界面');
  ui.note('已保存文件');
  const text = frame => frame.canvas.grid.map(row => row.map(cell => cell.ch).join('')).join('\n');
  const checkGrid = frame => {
    for (const line of frame.canvas.grid) assert.equal(width(line.map(cell => cell.ch).join('')), frame.canvas.cols);
  };
  for (const [cols, rows] of [[24, 7], [28, 12], [39, 17], [71, 23], [72, 22], [72, 23], [108, 32]]) {
    const frame = renderScreen(ui, cols, rows, 1);
    checkGrid(frame);
    assert.match(text(frame), /已保存文件/);
    assert.doesNotMatch(frame.canvas.ansi(1).join(''), /\x1b\[[\d;]*(?:38|48);/);
  }
  const request = ui.ask('运行项目测试？', undefined, 'approval');
  let frame = renderScreen(ui, 42, 18, 1);
  assert.match(text(frame), /› 拒绝/);
  assert.equal(frame.cursor, null);
  ui.keypress('', { name: 'right' });
  assert.match(text(renderScreen(ui, 24, 7, 1)), /› Y 允许一次/);
  ui.keypress('', { name: 'escape' });
  assert.equal(await request, 'n');
  const view = ui.showDocument('长文件名'.repeat(20), ['@@ -1 +1 @@', '-旧行', '+新行']);
  for (const depth of [1, 4, 8, 24]) {
    frame = renderScreen(ui, 72, 23, depth);
    checkGrid(frame);
    assert.match(text(frame), /\+新行/);
    assert.match(text(frame), /共 3 行/);
    assert.equal(frame.cursor, null);
  }
  ui.closeDocument(); await view;
  ui.close();
});

test('the film program plays and skips distinct shorts without interrupting the task or draft', async t => {
  const ui = await sample(t);
  ui.setSession('pond');
  let stops = 0;
  ui.startTurn('项目检查', () => { stops++; });
  ui.note('工具进度');
  ui.insert('下一项');
  const screenText = f => f.canvas.grid.map(row => row.map(cell => cell.ch).join('')).join('\n');
  const draw = () => renderScreen(ui, 108, 32);
  const first = draw().canvas.ansi(24);
  const openings = new Set();
  for (const [id, title, ending, lastShot] of [
    ['pot-encore', '锅盖返场', '单手消音', 49], ['return-mail', '纸飞机回信', '请戴好帽子', 55],
    ['runaway-shadow', '影子抢戏', '影子自己谢幕', 42], ['star-delivery', '送星回家', '点亮星座', 120],
  ]) {
    assert.equal(ui.tick, filmStart(id));
    assert.ok(!screenText(draw()).includes(title));
    const opening = draw().canvas.ansi(24);
    openings.add(opening);
    ui.tick += 9;
    assert.notDeepEqual(draw().canvas.ansi(24), opening);
    ui.tick = filmStart(id) + lastShot;
    assert.ok(!screenText(draw()).includes(ending));
    assert.notDeepEqual(draw().canvas.ansi(24), opening);
    ui.keypress(null, { name: 'f5' });
  }
  assert.equal(openings.size, 4);
  assert.equal(ui.tick, 0);
  assert.equal(ui.editor.text, '下一项');
  assert.equal(ui.queueSize, 0);
  ui.tick = filmLength;
  assert.deepEqual(draw().canvas.ansi(24), first);
  for (const big of [false, true]) {
    if (big) ui.keypress(null, { name: 'f3' });
    assert.equal(ui.cinema, big);
    for (const [theme, depth] of [['ink', 24], ['cream', 8], ['ink', 1]]) {
      ui.theme = theme;
      for (const [w, h] of [[108, 32], [80, 24], [42, 18], [30, 14], [24, 8], [18, 5]]) {
        const frame = renderScreen(ui, w, h, depth);
        assert.equal(frame.filmVisible, h > 5);
        assert.match(screenText(frame), /工具进度/);
        assert.match(screenText(frame), /下一项/);
        assert.ok(frame.cursor.x < w && frame.cursor.y < h);
        for (const row of frame.canvas.grid) assert.equal(width(row.map(c => c.ch).join('')), w);
      }
    }
  }
  ui.keypress(null, { name: 'return' });
  assert.equal(ui.queueSize, 1);
  ui.keypress(null, { name: 'escape' });
  assert.equal(stops, 1);
  assert.equal(draw().filmVisible, false);
  ui.finish('', '', true);
  assert.equal(ui.cinema, false);
  ui.close();
});

test('the default picture keeps the idle rail size during a task and F3 enlarges the actual pixels', async t => {
  const ui = await sample(t);
  ui.setSession('pond');
  const railWidth = (cols, rows) => {
    const { canvas } = renderScreen(ui, cols, rows, 24);
    const side = themes[ui.theme].side;
    return canvas.grid[5].filter(cell => cell.bg === side).length;
  };
  const idle108 = railWidth(108, 32), idle80 = railWidth(80, 24);
  ui.startTurn('检查项目', () => {});
  assert.equal(railWidth(108, 32), idle108, '108×32 rail stays the same width while running');
  assert.equal(railWidth(80, 24), idle80, '80×24 rail stays the same width while running');
  function pictureSize(cols, rows) {
    // In monochrome, only the picture uses white on black. Exclude its caption and margins.
    const { canvas } = renderScreen(ui, cols, rows, 1);
    const widths = canvas.grid.map(line => line.filter(cell => cell.fg === '#FFFFFF' && cell.bg === '#000000').length);
    return [Math.max(...widths), widths.filter(Boolean).length];
  }
  for (const [cols, rows, minWidth, minHeight] of [[108, 32, 24, 8], [80, 24, 18, 6],
    [42, 18, 19, 6], [30, 14, 9, 3], [24, 8, 9, 3]]) {
    const [w, h] = pictureSize(cols, rows);
    assert.ok(w >= minWidth && h >= minHeight, `default ${cols}×${rows}: ${w}×${h}`);
    ui.keypress(null, { name: 'f3' });
    const [zoomW, zoomH] = pictureSize(cols, rows);
    assert.ok(zoomW > w && zoomH > h, `F3 ${cols}×${rows}: ${zoomW}×${zoomH}`);
    ui.keypress(null, { name: 'f3' });
  }
  ui.close();
});

test('the film clock pauses for input, carries its frame to the next task and honors reduced motion', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const ui = await sample(t);
  ui.output = { columns: 80, rows: 24, write() {} };
  ui.reduceMotion = false;
  ui.setSession('pond');
  ui.startTurn('第一项', () => {});
  ui.draw(); t.mock.timers.tick(filmInterval);
  assert.equal(ui.tick, 1);
  const question = ui.ask('可以读取文件吗？', undefined, 'approval');
  ui.draw(); t.mock.timers.tick(4 * filmInterval);
  ui.keypress(null, { name: 'f5' });
  assert.equal(ui.frame.filmVisible, false);
  assert.equal(ui.tick, 1);
  ui.keypress(null, { name: 'escape' }); await question;
  ui.phase = 'tool';
  ui.draw(); t.mock.timers.tick(filmInterval);
  assert.equal(ui.tick, 2);
  ui.keypress(null, { name: 'f1' }); ui.draw();
  assert.equal(ui.frame.filmVisible, false);
  ui.keypress(null, { name: 'f1' });
  ui.finish('完成'); ui.draw(); t.mock.timers.tick(filmInterval);
  assert.equal(ui.frame.filmVisible, false);
  assert.equal(ui.tick, 2);
  ui.startTurn('第二项', () => {});
  ui.reduceMotion = true;
  ui.draw(); t.mock.timers.tick(10 * filmInterval);
  assert.equal(ui.frame.filmVisible, true);
  assert.equal(ui.tick, 2);
  ui.keypress(null, { name: 'f5' });
  t.mock.timers.tick(4 * filmInterval);
  assert.equal(ui.tick, filmStart('return-mail'));
  ui.close();
});

test('the opening film rotates on visible playback across launches and survives other preference changes', async t => {
  const first = await sample(t);
  const options = { cwd: first.cwd, preferences: first.preferences, output: { rows: 24, columns: 80, write() {} } };
  for (const [id,next] of [['pot-encore','return-mail'],['return-mail','runaway-shadow'],
    ['runaway-shadow','star-delivery'],['star-delivery','pot-encore']]) {
    const ui = new Workbench(options);
    ui.reduceMotion = true;
    assert.equal(ui.tick, filmStart(id));
    ui.draw();
    ui.toggleTheme();
    assert.equal(JSON.parse(await readFile(ui.preferences)).nextFilm ?? 'pot-encore', id);
    ui.setSession('test');
    ui.startTurn('等待一会儿', () => {});
    ui.draw();
    ui.draw();
    assert.equal(JSON.parse(await readFile(ui.preferences)).nextFilm, next);
    ui.close();
  }
  first.close();
});

test('the wheel and End scroll the transcript while the draft stays intact', async t => {
  const ui = await sample(t);
  ui.setSession('scroll-view');
  ui.startTurn('请解释这个项目', () => {});
  for (let i = 1; i <= 40; i++) ui.note('记录 ' + i);
  ui.finish('');
  ui.insert('保留草稿');
  ui.output = { columns: 100, rows: 30, write() {} };
  ui.draw();
  assert.ok(ui.frame.maxScroll > 30, 'transcript taller than viewport: ' + ui.frame.maxScroll);
  const report = parts => { for (const part of parts) ui.keypress(undefined, { sequence: part }); };
  const shown = () => renderScreen(ui, 100, 30, 1).canvas.grid.map(row => row.map(cell => cell.ch).join('')).join('\n');

  report(['\x1b[<', '64', ';', '1', '0', ';', '5', 'M']);
  assert.equal(ui.scroll, 3, 'one SGR wheel notch scrolls up three rows');
  report(['\x1b[<', '64', ';', '1', '0', ';', '5', 'M']);
  assert.equal(ui.scroll, 6);
  report(['\x1b[<', '65', ';', '1', '0', ';', '5', 'M']);
  assert.equal(ui.scroll, 3);
  assert.equal(ui.editor.text, '保留草稿', 'mouse frames never reach the draft');
  assert.match(shown(), /上翻记录/);
  assert.match(shown(), /滚轮/);

  ui.keypress(undefined, { name: 'pageup' });
  assert.equal(ui.scroll, 3 + ui.frame.page);
  ui.keypress(undefined, { name: 'end' });
  assert.equal(ui.scroll, 0, 'End returns to the newest line');

  report(['\x1b[<', '0', ';', '1', '0', ';', '5', 'M']);
  assert.equal(ui.scroll, 0, 'a click scrolls nothing');
  assert.equal(ui.editor.text, '保留草稿', 'click frames never reach the draft');
  report(['\x1b[M', '`', '5', '!']);
  assert.equal(ui.scroll, 3, 'legacy X10 wheels still scroll');
  assert.equal(ui.editor.text, '保留草稿');
  ui.close();
});

test('incremental transcript cache matches full rebuild across appends, tool completion and expansion', async t => {
  const ui = await sample(t);
  ui.setSession('cache-check');
  ui.startTurn('hello world\nsecond line', () => {});
  assert.deepEqual(ui.transcript(60), transcriptRows(ui.items, 60, false));
  ui.notify({ method: 'session.event', params: { sessionId: 'cache-check', event: {
    type: 'tool/call', data: { callId: 'c1', name: 'read', arguments: JSON.stringify({ file_path: 'src/runtime.mjs' }) },
  } } });
  assert.deepEqual(ui.transcript(60), transcriptRows(ui.items, 60, false));
  ui.note('intermediate note');
  assert.deepEqual(ui.transcript(60), transcriptRows(ui.items, 60, false));
  ui.notify({ method: 'session.event', params: { sessionId: 'cache-check', event: {
    type: 'tool/result', data: { message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: 'line1\nline2\nline3' }] } },
  } } });
  assert.deepEqual(ui.transcript(60), transcriptRows(ui.items, 60, false));
  ui.expanded = true;
  assert.deepEqual(ui.transcript(60), transcriptRows(ui.items, 60, true));
  ui.finish('final answer');
  assert.deepEqual(ui.transcript(60), transcriptRows(ui.items, 60, true));
  ui.close();
});

test('standalone TerminalPetApp animates strolling, petting, pure-pet mode and live chat/progress', async () => {
  const { createServer } = await import('node:http');
  const token = 'a'.repeat(64);
  const relayed = [];
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + token) { res.writeHead(403).end(); return; }
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/api/state') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        session: 's1', model: 'deepseek-flash', project: 'demo', cwd: process.cwd(),
        phase: 'tool', turns: 1, completions: 0, queued: 0, revision: 0, sound: false,
        prefs: { pose: 'auto', muted: true, x: 0.5 }, task: '检查测试入口',
        tools: [{ index: 0, name: 'read', target: 'src/app.mjs', pending: true, failed: false, tail: 'reading...' }],
      }));
      return;
    }
    if (url.pathname === '/api/history') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('[]');
      return;
    }
    if (url.pathname === '/api/log') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ target: 'src/app.mjs', output: 'full tool output' }));
      return;
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks));
    if (url.pathname === '/api/chat') {
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.write(JSON.stringify({ delta: '呱！正在读 app.mjs' }) + '\n');
      res.end(JSON.stringify({ done: { id: 1, kind: 'chat', question: body.text, answer: '呱！正在读 app.mjs', model: body.model } }) + '\n');
      return;
    }
    if (url.pathname === '/api/relay') {
      relayed.push(body.text);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 2, kind: 'relay', question: body.text, answer: '已交给主会话。', model: body.model }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const app = new TerminalPetApp({
    origin, token, theme: 'ink', soundEnabled: false,
    input: { isRaw: false, on() {}, once() {}, off() {}, resume() {}, pause() {} },
    output: { columns: 58, rows: 30, write() {}, on() {}, off() {} },
  });
  try {
    await app.poll();
    assert.equal(app.online, true);
    assert.equal(app.state.phase, 'tool');

    const checkSizes = () => {
      for (const theme of ['ink', 'cream']) {
        app.theme = theme;
        for (const [cols, rows] of [[58, 30], [44, 20], [24, 10]]) {
          const frame = renderTerminalPet(app, cols, rows, 24);
          for (const row of frame.canvas.grid) assert.equal(width(row.map(c => c.ch).join('')), cols);
          if (frame.cursor) assert.ok(frame.cursor.x < cols && frame.cursor.y < rows);
        }
      }
      app.theme = 'ink';
    };
    checkSizes();

    // Animation advances and moves Naiwa smoothly.
    app.pauseTicks = 0;
    const x0 = app.xRatio;
    app.stepAnimation();
    assert.notEqual(app.xRatio, x0);

    // Clicking on Naiwa pets/tickles it; clicking far side calls Naiwa over.
    app.frame = renderTerminalPet(app, 58, 30, 24);
    app.handleMouseClick(Math.round(58 * app.xRatio), app.frame.stageTop + 3);
    assert.ok(app.tickledUntil > Date.now());
    assert.equal(app.tickleCount, 1);
    assert.equal(app.hop, 0);
    app.handleMouseClick(52, app.frame.stageTop + 3);
    assert.ok(app.targetX > 0.7);

    // Slash menu filters commands cleanly.
    app.insert('/转');
    assert.equal(app.menu.items[0].name, 'relay');
    checkSizes();
    app.keypress('', { name: 'escape' });
    assert.equal(app.menu, null);
    app.editor = { text: '', caret: 0 };

    // /pure toggles pure-pet mode; arrows walk, Enter returns to chat.
    app.insert('/pure');
    await app.submit();
    assert.equal(app.purePet, true);
    checkSizes();
    const beforeWalk = app.xRatio;
    app.keypress('', { name: 'left' });
    assert.ok(app.xRatio < beforeWalk);
    app.keypress('', { name: 'return' });
    assert.equal(app.purePet, false);

    // /pose rejects removed ballet, accepts rich non-jumping actions, and /theme toggles ink/cream.
    app.insert('/pose 芭蕾');
    await app.submit();
    assert.equal(app.pose, 'auto');
    assert.equal(app.noticeTone, 'error');
    for (const [cmd, expected] of [['钓鱼', 'fish'], ['喝茶', 'tea'], ['听歌', 'sing'], ['伸懒腰', 'stretch'], ['打盹', 'sleep'], ['打滚', 'roll'], ['游泳', 'swim'], ['骑车', 'tool'], ['庆祝', 'celebrate']]) {
      app.insert('/pose ' + cmd);
      await app.submit();
      assert.equal(app.pose, expected);
      app.stepAnimation();
      checkSizes();
    }
    app.insert('/pose 跟随');
    await app.submit();
    assert.equal(app.pose, 'auto');
    // Idle autonomous scheduler rotates through varied pond activities without constant hopping.
    app.state = { ...app.state, phase: 'idle' };
    app.targetX = null;
    app.tickledUntil = 0;
    app.celebrateUntil = 0;
    const firstActivity = app.idleActivity;
    for (let i = 0; i < 70; i++) app.stepAnimation();
    assert.notEqual(app.idleActivity, firstActivity);
    assert.equal(app.hop, 0);
    app.insert('/theme');
    await app.submit();
    assert.equal(app.theme, 'cream');
    app.insert('/theme');
    await app.submit();
    assert.equal(app.theme, 'ink');

    // Side chat streams and stores reply; /relay pre-fills suggestion and Enter relays to main session.
    app.insert('在干嘛呢？');
    await app.submit();
    assert.equal(app.rows.length, 1);
    assert.equal(app.rows[0].answer, '呱！正在读 app.mjs');
    app.insert('/relay');
    await app.submit();
    assert.equal(app.relayMode, true);
    assert.equal(app.editor.text, '呱！正在读 app.mjs');
    await app.submit();
    assert.deepEqual(relayed, ['呱！正在读 app.mjs']);
    checkSizes();

    // /progress opens tool list; Enter opens full tool log; Esc returns.
    app.insert('/progress');
    await app.submit();
    assert.equal(app.tab, 'progress');
    checkSizes();
    await app.openSelectedTool();
    assert.match(app.viewer.lines.join('\n'), /full tool output/);
    checkSizes();
    app.keypress('', { name: 'escape' });
    assert.equal(app.viewer, null);
    app.insert('/chat');
    await app.submit();
    assert.equal(app.tab, 'chat');
  } finally {
    app.close();
    server.closeAllConnections();
    await new Promise(ok => server.close(ok));
  }
});

test('SixelProbe parses split DA1/CSI-16t responses without leaking input and Sixel renderers emit valid frames', async t => {
  const ui = await sample(t);
  ui.setSession('sixel');
  ui.insert('保留');
  for (const part of ['\x1b[?', '6', '1', ';', '4', ';', '2', '2', 'c']) ui.keypress(part.length === 1 ? part : undefined, { sequence: part });
  assert.equal(ui.sixelReady, true);
  assert.equal(ui.editor.text, '保留');
  ui.keypress(undefined, { sequence: '\x1b[6;20' });
  for (const part of [';', '1', '0', 't']) ui.keypress(part, { sequence: part });
  assert.equal(ui.cellH, 20);
  assert.equal(ui.cellW, 10);
  assert.equal(ui.editor.text, '保留');

  for (const action of ['stroll', 'fish', 'tea', 'sing', 'stretch', 'sleep', 'roll', 'swim', 'tool', 'thinking', 'alert', 'tickle', 'done', 'celebrate']) {
    const m = actionMotion(action, 24, 1, false, action === 'stroll');
    if (action !== 'celebrate') assert.equal(m.hop, 0, action + ' should not hop');
    const portrait = renderPortraitSixel(m.pose, m.frame, 29, 15, 10, 20, themes.ink, {
      hop: m.hop, scaleX: m.scaleX, scaleY: m.scaleY, shear: m.shear, sink: m.sink,
      waveTick: 2, splash: 2, fx: m.fx, fxTick: 24,
    });
    assert.ok(portrait.startsWith('\x1bP0;1;0q"1;1;290;300'));
    assert.ok(portrait.endsWith('\x1b\\'));
  }
  const film = renderFilmSixel(0, 29, 15, 10, 20, themes.ink);
  assert.ok(film.startsWith('\x1bP0;1;0q"1;1;290;300'));
  assert.ok(film.endsWith('\x1b\\'));

  const frame = renderScreen(ui, 108, 32, 24);
  assert.ok(frame.sixel?.data.startsWith('\x1bP0;1;0q'));

  // Kitty & iTerm2 HD protocols (macOS Ghostty, Kitty, iTerm2, WezTerm) emit valid PNG payloads.
  assert.equal(detectGraphicsProtocol({ TERM_PROGRAM: 'ghostty' }), 'kitty');
  assert.equal(detectGraphicsProtocol({ TERM_PROGRAM: 'iTerm.app' }), 'iterm2');
  assert.equal(detectGraphicsProtocol({ KITTY_WINDOW_ID: '1' }), 'kitty');
  assert.equal(detectGraphicsProtocol({ NAIWA_GRAPHICS: 'off', TERM_PROGRAM: 'iTerm.app' }), '');

  const kittyProbe = new GraphicsProbe();
  for (const part of ['\x1b_G', 'i', '=', '3', '1', ';', 'O', 'K', '\x1b', '\\']) {
    assert.equal(kittyProbe.consume(part.length === 1 ? part : undefined, { sequence: part }), true);
  }
  assert.equal(kittyProbe.protocol, 'kitty');
  assert.equal(clearGraphics('kitty'), '\x1b_Ga=d,d=I,i=1,q=2\x1b\\');

  const kittyPortrait = renderPortraitSixel('fish', 0, 29, 15, 10, 20, themes.ink, { protocol: 'kitty' });
  assert.ok(kittyPortrait.startsWith('\x1b_Ga=T,f=100,i=1,p=1,q=2,c=29,r=15,C=1,'));
  const kittyPayload = [...kittyPortrait.matchAll(/;([A-Za-z0-9+/=]+)\x1b\\/g)].map(m => m[1]).join('');
  assert.deepEqual(Buffer.from(kittyPayload, 'base64').subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));

  const itermPortrait = renderPortraitSixel('tea', 2, 29, 15, 10, 20, themes.ink, { protocol: 'iterm2' });
  assert.ok(itermPortrait.startsWith('\x1b]1337;File=inline=1;width=29;height=15;preserveAspectRatio=0:'));
  assert.ok(itermPortrait.endsWith('\x07'));
  const itermB64 = itermPortrait.slice(itermPortrait.indexOf(':') + 1, -1);
  assert.deepEqual(Buffer.from(itermB64, 'base64').subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));

  const kittyFilm = renderFilmSixel(0, 29, 15, 10, 20, themes.ink, 'kitty');
  assert.ok(kittyFilm.startsWith('\x1b_Ga=T,f=100,i=1,p=1,q=2,c=29,r=15,C=1,'));

  // Expanded 26-command slash bar supports category filtering, usage footer, and /pose + /hd controls.
  assert.ok(builtins.length >= 26);
  const frogCmds = filterOptions(builtins, '奶蛙').map(c => c.name);
  assert.ok(frogCmds.includes('pet') && frogCmds.includes('pose') && frogCmds.includes('film') && frogCmds.includes('sound'));
  ui.setRailPose('fish');
  assert.equal(ui.railPose, 'fish');
  ui.toggleHd();
  assert.equal(ui.sixelReady, false);
  ui.toggleHd();
  assert.equal(ui.sixelReady, true);
  ui.readTask();
  ui.editor = { text: '/', caret: 1 };
  const menuFrame = renderScreen(ui, 108, 32, 24);
  const menuText = menuFrame.canvas.grid.map(r => r.map(cell => cell.ch).join('')).join('\n');
  assert.match(menuText, /\[核心\]/);
  assert.match(menuText, /用法 \//);
  ui.close();
});

test('real TUI exchanges input with the Harness in a pseudo-terminal', { timeout: 120000 }, async () => {
  const probe = fileURLToPath(new URL('../test-support/pty-probe.mjs', import.meta.url));
  await promisify(execFile)(process.execPath, [probe], { timeout: 110000, windowsHide: true });
});
