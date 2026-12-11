import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { messagesReply, responsesReply } from './messages.mjs';
import { git } from '../src/files.mjs';

const require = createRequire(import.meta.url);
const { Terminal } = require('@xterm/headless');
const { spawn } = require('node-pty');
const entry = fileURLToPath(new URL('../bin/naiwa-code.mjs', import.meta.url));

async function probe() {
  const parent = resolve(tmpdir());
  const dir = await mkdtemp(join(parent, 'naiwa-pty-'));
  const workspace = join(dir, 'pond-notes');
  const sibling = join(dir, '邻居 项目');
  const emulator = new Terminal({ cols: 108, rows: 32, allowProposedApi: true });
  const requests = [];
  const openaiRequests = [];
  const openaiKey = 'naiwa-pty-openai-fixture';
  let streamClosed = false;
  const replies = [
    { type: 'tool_use', name: 'read', input: { file_path: 'src/hello.js' } },
    { type: 'text', text: '入口在 src/hello.js。\n它导出 greet 函数，按名字生成问候语。' },
    { type: 'tool_use', name: 'ask_user_question', input: { questions: [
      { id: 'scope', question: '查看哪一部分？', options: [{ label: '入口' }, { label: '测试' }] },
    ] } },
    { type: 'text', text: '收到，接下来查看测试。' },
    { type: 'tool_use', name: process.platform === 'win32' ? 'pwsh' : 'bash', input: {
      command: 'node --version', description: 'Check the local Node version', sandbox_permissions: 'workspace-write',
      justification: '验证工作区的授权选择。',
    } },
    { type: 'text', text: '已收到授权结果。' },
    { type: 'text', text: '新模型收到项目命令。' },
    { type: 'text', text: '独立会话的答复。' },
    { type: 'text', text: '恢复后的答复。' },
    null, // Pending native request, cancelled with Esc.
    { type: 'text', text: '第一条队列已完成。' },
    { type: 'text', text: '第二条队列已完成。' },
  ];
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || !['/v1/messages', '/v1/responses'].includes(req.url)) { res.writeHead(404).end(); return; }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    if (req.url === '/v1/responses') {
      if (req.headers.authorization !== 'Bearer ' + openaiKey) { res.writeHead(401).end(); return; }
      const index = openaiRequests.push(body) - 1;
      responsesReply(res, { type: 'message', id: 'msg_switch', role: 'assistant', status: 'completed',
        content: [{ type: 'output_text', text: 'OpenAI 密钥验证完成。', annotations: [] }] }, index);
      return;
    }
    requests.push(body);
    const i = requests.length - 1;
    if (replies[i] === null) {
      res.on('close', () => { streamClosed = true; });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.flushHeaders();
      return;
    }
    messagesReply(res, replies[i] ?? { type: 'text', text: '多余的请求' }, i);
  });
  let term, exited = false;
  const screen = () => Array.from({ length: emulator.rows }, (_, y) =>
    emulator.buffer.active.getLine(emulator.buffer.active.viewportY + y)?.translateToString(true) ?? '').join('\n');
  async function waitFor(predicate, label, timeout = 25000) {
    const end = Date.now() + timeout;
    while (!predicate()) {
      if (Date.now() > end || exited) throw new Error('TUI did not reach ' + label + '\n' + screen());
      await delay(45);
    }
  }
  const visible = text => waitFor(() => screen().includes(text), text);
  const atDirectory = name => waitFor(() => {
    const buffer = emulator.buffer.active;
    const rail = Array.from({ length: emulator.rows }, (_, row) =>
      buffer.getLine(buffer.viewportY + row)?.translateToString(true, 0, 32).trim());
    const label = rail.indexOf('工作目录');
    return label >= 0 && (rail[label + 1] === name || rail[label + 1].endsWith(' › ' + name) ||
      rail[label + 1].endsWith(name) && rail[label + 2].includes('项目外'));
  }, 'working directory ' + name);
  async function capture(name) {
    const dest = process.env.NAIWA_TEST_CELLS;
    if (!dest) return;
    await mkdir(dest, { recursive: true });
    const rows = Array.from({ length: emulator.rows }, (_, y) => {
      const line = emulator.buffer.active.getLine(emulator.buffer.active.viewportY + y);
      return Array.from({ length: emulator.cols }, (_, x) => {
        const cell = line.getCell(x);
        return [cell.getChars(), cell.getWidth(), cell.getFgColor(), cell.getBgColor(), cell.isBold() ? 1 : 0];
      });
    });
    await writeFile(join(dest, name + '.json'), JSON.stringify(rows));
  }

  try {
    await mkdir(sibling);
    await mkdir(join(workspace, 'src'), { recursive: true });
    await mkdir(join(workspace, '.naiwa', 'commands'), { recursive: true });
    await writeFile(join(workspace, '.naiwa', 'commands', 'inspect.md'), '---\ndescription: 查看指定模块\n---\n检查这个目标：$ARGUMENTS');
    const script = join(workspace, 'src', 'hello.js');
    const base = 'export function greet(name) {\n  return "Hello, " + name;\n}\n';
    await writeFile(script, base);
    await git(workspace, ['init', '-q']);
    await git(workspace, ['add', '.']);
    await git(workspace, ['-c', 'user.name=Naiwa', '-c', 'user.email=naiwa@localhost', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'fixture']);
    await writeFile(script, base + '// user edit before the turn\n');
    await new Promise((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
    const env = { ...process.env, NAIWA_HOME: join(dir, 'home'), NAIWA_MODEL: 'deepseek-flash', NAIWA_SOUND: '0', NAIWA_REDUCE_MOTION: '0',
      DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + server.address().port,
      OPENAI_BASE_URL: 'http://127.0.0.1:' + server.address().port + '/v1',
      TERM: 'xterm-256color', COLORTERM: 'truecolor', FORCE_COLOR: '3', DSH_TELEMETRY_DISABLED: '1',
      DSH_PERMISSION_MODE: 'read-only' };
    delete env.NO_COLOR;
    delete env.NODE_TEST_CONTEXT;
    delete env.DEEPSEEK_API_KEY;
    delete env.OPENAI_API_KEY;
    delete env.NAIWA_PORTABLE_ROOT;
    // Keep a terminal parent alive while the CLI restores the screen. ConPTY can
    // close its output socket before node-pty receives the native process status.
    const statusFile = join(dir, 'exit.json');
    const supervisor = [
      "const result = require('node:child_process').spawnSync(process.execPath, process.argv.slice(2), {stdio:'inherit'});",
      "require('node:fs').writeFileSync(process.argv[1], JSON.stringify({code:result.status, signal:result.signal}));",
      "setTimeout(() => process.exit(result.status ?? 1), 200);",
    ].join('\n');
    term = spawn(process.execPath, ['-e', supervisor, statusFile, entry, '--cwd', workspace],
      { cwd: workspace, cols: emulator.cols, rows: emulator.rows, env });
    let terminalOutput = '';
    term.onData(data => { terminalOutput += data; emulator.write(data); });
    const done = new Promise(ok => term.onExit(e => { exited = true; ok(e.exitCode); }));
    await visible('DeepSeek API Key');
    term.write('naiwa-local-test\r');
    await visible('待命');
    assert.equal(emulator.buffer.active.type, 'alternate');
    await capture('ink');
    term.write('\x1bOP'); await visible('键盘与命令');
    term.write('\x1b'); await visible('从哪里开始');
    term.write('\t'); await visible('Enter 填入');
    term.write('\r'); await visible('阅读项目说明');
    term.write('\x15'); await visible('描述任务');
    term.write('检查项目的入口函数。 @hel'); await visible('引用文件'); await visible('1  export function greet');
    await capture('files');
    assert.equal(requests.length, 0);
    term.write('\t'); await visible('@src/hello.js');
    term.write('\r'); await visible('按名字生成问候语');
    assert.equal(requests.length, 2);
    assert.match(JSON.stringify(requests[0].messages.at(-1)), /@src\/hello\.js/);
    assert.match(JSON.stringify(requests[1].messages.at(-1)), /function greet/);
    term.write('\x1bOS'); await visible('return "Hello');
    term.write('\x1bOQ'); await visible('奶油'); await visible('本轮完成');
    await capture('cream');
    assert.equal(JSON.parse(await readFile(join(env.NAIWA_HOME, 'appearance.json'))).theme, 'cream');
    emulator.resize(50, 18); term.resize(50, 18);
    await waitFor(() => screen().includes('本轮完成') && screen().includes('输入任务'), 'narrow layout');
    await capture('compact');
    term.write('选择要查看的部分\r'); await visible('查看哪一部分');
    term.write('2\r'); await visible('接下来查看测试');
    assert.match(JSON.stringify(requests[3].messages.at(-1)), /测试/);
    term.write('检查授权提示\r'); await visible('操作授权');
    assert.match(screen(), /node --version/);
    term.write('\r'); await visible('已收到授权结果');
    assert.match(JSON.stringify(requests[5].messages.at(-1)), /rejected|denied/i);
    emulator.resize(108, 32); term.resize(108, 32);
    await atDirectory('pond-notes');
    term.write('/cd\r'); await visible('目录路径');
    term.write('\x1b'); await visible('输入任务');
    await atDirectory('pond-notes');
    term.write('/cd\r'); await visible('目录路径');
    term.write('sr'); await visible('子目录'); term.write('\t'); await visible('进入此目录');
    term.write('\r'); await atDirectory('src');
    await visible('pond-notes › src');
    term.write('/pwd\r'); await visible('当前工作目录 ');
    term.write('/cd hello.js\r'); await visible('找不到可进入的目录 hello.js');
    term.write('/cd 不存在的目录\r'); await visible('找不到可进入的目录 不存在的目录');
    await atDirectory('src');
    term.write('/cd ' + sibling + '\r'); await atDirectory('邻居 项目');
    await visible('写入范围');
    term.write('/cd\r'); await visible('最近访问'); term.write('\x1b'); await visible('输入任务');
    term.write('/cd -\r'); await atDirectory('src');
    term.write('/cd ..\r'); await atDirectory('pond-notes');
    term.write('/cd -\r'); await atDirectory('src');
    assert.equal(requests.length, 6);
    term.write('/rename 原始项目\r'); await visible('会话已命名为 原始项目');
    term.write('/session\r'); await visible('原始项目 · session-');
    const original = screen().match(/原始项目 · (session-[\w-]+)/)[1];
    term.write('/'); await visible('斜杠命令');
    await visible('/resume');
    term.write('\x1b[B\x1b[B'); await visible('输入或粘贴目录路径，继续当前会话');
    await capture('slash');
    term.write('mo'); await visible('/model');
    term.write('\r'); await visible('DeepSeek-V4-Pro');
    term.write('\x1b[B\r'); await visible('当前模型 deepseek-v4-pro');
    await atDirectory('src');
    term.write('/ins\t'); await visible('/inspect ');
    term.write('src/hello.js\r'); await visible('新模型收到项目命令');
    assert.equal(requests[6].model, 'deepseek-v4-pro');
    assert.match(JSON.stringify(requests[6].messages), /按名字生成问候语/);
    assert.match(JSON.stringify(requests[6].messages.at(-1)), /检查这个目标：src\/hello\.js/);
    term.write('/new\r'); await visible('从哪里开始');
    await atDirectory('src');
    term.write('/cd ..\r'); await atDirectory('pond-notes');
    term.write('/model flash\r'); await visible('当前模型 deepseek-flash');
    term.write('/rename 第二次讨论\r'); await visible('会话已命名为 第二次讨论');
    term.write('第二个会话的独立问题\r'); await visible('独立会话的答复');
    assert.equal(requests[7].model, 'deepseek-flash');
    assert.doesNotMatch(JSON.stringify(requests[7].messages), /按名字生成问候语|检查这个目标/);
    term.write('/resume\r'); await visible('输入名称或关键词'); await visible('第二次讨论');
    term.write('原始'); await visible('原始项目'); term.write('\r'); await visible('已恢复 原始项目');
    await atDirectory('src');
    assert.ok(screen().includes(original), screen());
    assert.ok(screen().includes('新模型收到项目命令'), screen());
    term.write('继续原先的讨论\r'); await visible('恢复后的答复');
    assert.equal(requests[8].model, 'deepseek-v4-pro');
    assert.match(JSON.stringify(requests[8].messages), /新模型收到项目命令/);
    assert.doesNotMatch(JSON.stringify(requests[8].messages), /第二个会话的独立问题/);
    term.write('/resume 没有这个会话\r'); await visible('找不到匹配的会话');
    term.write('/commands\r'); await visible('创建项目命令');
    term.write('\r'); await visible('命令名称');
    term.write('review\r'); await visible('菜单说明');
    term.write('审阅改动\r'); await visible('提示词正文');
    term.write('审阅 $ARGUMENTS 的改动\r'); await visible('已创建 /review');
    assert.match(await readFile(join(workspace, '.naiwa', 'commands', 'review.md'), 'utf8'), /审阅 \$ARGUMENTS 的改动/);
    term.write('/review'); await visible('项目命令');
    term.write('\x15'); await visible('描述任务');
    assert.equal(requests.length, 9);
    term.write('等待停止的任务\r');
    await waitFor(() => requests.length === 10, 'pending model request');
    const titles = ['锅盖返场','纸飞机回信','影子抢戏','送星回家'];
    await visible('F3 放大短片');
    assert.ok(titles.every(title => !screen().includes(title)));
    const filmPixels = () => {
      const buffer = emulator.buffer.active;
      return Array.from({ length: 13 }, (_, y) => {
        const line = buffer.getLine(buffer.viewportY + y + 6);
        return Array.from({ length: 28 }, (_, x) => {
          const cell = line.getCell(x + 3);
          return [cell.getChars(), cell.getFgColor(), cell.getBgColor()].join('/');
        }).join(' ');
      }).join('\n');
    };
    const firstFrame = filmPixels();
    await waitFor(() => filmPixels() !== firstFrame, 'the film advances while the provider is waiting');
    term.write('\x1bOR'); await visible('缩小短片'); await visible('工作记录');
    const beforeSkip = filmPixels();
    term.write('\x1b[15~');
    await waitFor(() => filmPixels() !== beforeSkip, 'F5 switches to the next short');
    assert.ok(titles.every(title => !screen().includes(title)));
    assert.equal(requests.length, 10);
    await capture('cinema');
    await writeFile(script, base.replace('Hello, ', 'Hi, ') + '// user edit before the turn\n');
    term.write('/diff\r'); await visible('已排队 1');
    term.write('队列任务甲\r'); await visible('已排队 2');
    term.write('队列任务乙\r'); await visible('已排队 3');
    term.write('\x1b');
    await visible('最近一轮 · 文件改动');
    await waitFor(() => streamClosed, 'cancelled provider stream');
    assert.equal(requests.length, 10);
    await visible('轮前 · 未暂存');
    await visible('+1 −1');
    term.write('\r'); await visible('@@'); await visible('+  return "Hi, "');
    await capture('diff');
    assert.ok(!screen().includes('+// user edit before the turn'), screen());
    term.write('\x1b'); await visible('最近一轮 · 文件改动');
    term.write('\x1b'); await visible('第二条队列已完成');
    assert.match(JSON.stringify(requests[10].messages.at(-1)), /队列任务甲/);
    assert.match(JSON.stringify(requests[11].messages.at(-1)), /队列任务乙/);
    assert.match(JSON.stringify(requests[11].messages), /第一条队列已完成/);
    assert.equal(requests.length, 12);
    // The wheel arrives as a single frame; the newest record must stay reachable with End.
    term.write('\x1b[<64;10;5M\x1b[<64;10;5M');
    await visible('上翻记录');
    assert.ok(screen().includes('滚轮'), screen());
    term.write('\x1b[4~');
    await waitFor(() => !screen().includes('上翻记录'), 'End returns to the newest line');
    assert.ok(screen().includes('第二条队列已完成'), screen());
    term.write('/session\r'); await visible('原始项目 · ' + original);
    term.write('/model openai\r'); await visible('OpenAI API Key');
    term.write('\x1b'); await visible('OpenAI 需要你自己的密钥');
    term.write('/status\r'); await visible('模型 deepseek-v4-pro');
    assert.equal(openaiRequests.length, 0);
    term.write('/model openai\r'); await visible('OpenAI API Key');
    term.write(openaiKey); await visible('••••');
    term.write('\r'); await visible('当前模型 openai/gpt-5.4-mini');
    term.write('接着刚才的讨论\r'); await visible('OpenAI 密钥验证完成');
    assert.equal(openaiRequests.length, 1);
    assert.equal(openaiRequests[0].model, 'gpt-5.4-mini');
    assert.match(JSON.stringify(openaiRequests[0].input), /第二条队列已完成/);
    assert.ok(!terminalOutput.includes(openaiKey), 'the TUI echoed the OpenAI credential');
    term.write('/pet link\r'); await visible('http://127.0.0.1:');
    term.write('/pet off\r'); await visible('奶蛙桌宠已关闭');
    term.write('/exit\r');
    await Promise.race([done, delay(18000, null, { ref: false }).then(() => { throw Error('TUI exit timeout'); })]);
    const finishBy = Date.now() + 15000;
    while (!existsSync(statusFile) && Date.now() < finishBy) await delay(50);
    assert.deepEqual(JSON.parse(await readFile(statusFile, 'utf8')), { code: 0, signal: null }, screen());
    await new Promise(ok => emulator.write('', ok));
    assert.equal(emulator.buffer.active.type, 'normal');
    assert.match(screen(), /会话 session-/);
  } finally {
    if (term && !exited) term.kill();
    emulator.dispose();
    server.closeAllConnections();
    if (server.listening) await new Promise(ok => server.close(ok));
    assert.equal(dirname(resolve(dir)), parent);
    assert.ok(basename(dir).startsWith('naiwa-pty-'));
    await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }
}

// Windows ConPTY may retain a helper handle after its child exited. All owned resources are closed above.
probe().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
