// Exercise an extracted distribution as a new Windows user, with only system tools on PATH.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { messagesReply, responsesReply } from './messages.mjs';

const require = createRequire(import.meta.url);
const { Terminal } = require('@xterm/headless');
const pty = require('node-pty');
if (process.platform !== 'win32' || !process.argv[2]) throw Error('Pass the extracted Windows x64 release folder.');
const install = await realpath(process.argv[2]);
const bundledNode = join(install, 'runtime', 'node.exe');
const osRoot = process.env.SystemRoot;
const cmd = join(osRoot, 'System32', 'cmd.exe');
const parent = await realpath(process.argv[3] ?? tmpdir());
const dir = await mkdtemp(join(parent, 'naiwa-recipient-'));
const appHome = join(dir, 'naiwa-data'), project = join(dir, '收件人 项目');
const mockKey = 'naiwa-local-' + randomBytes(18).toString('hex');
const openaiKey = mockKey + '-openai';
const digest = createHash('sha256').update(mockKey).digest('hex');
const env = {
  SystemRoot: osRoot, WINDIR: osRoot, COMSPEC: cmd, SystemDrive: process.env.SystemDrive,
  ProgramFiles: process.env.ProgramFiles, ProgramData: process.env.ProgramData,
  PATH: [join(osRoot, 'System32'), osRoot, join(osRoot, 'System32/WindowsPowerShell/v1.0')].join(';'),
  PATHEXT: '.COM;.EXE;.BAT;.CMD',
  USERPROFILE: process.env.USERPROFILE, APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA,
  USERNAME: process.env.USERNAME, USERDOMAIN: process.env.USERDOMAIN, OS: 'Windows_NT',
  TEMP: join(dir, 'temp'), TMP: join(dir, 'temp'), NAIWA_HOME: appHome,
  DSH_TELEMETRY_DISABLED: '1', NAIWA_SOUND: '0', TERM: 'xterm-256color', FORCE_COLOR: '3',
};

async function run(executable, args, childEnv = env) {
  const child = spawn(executable, args, { env: childEnv, cwd: install, windowsHide: true, stdio: 'pipe', timeout: 90000 });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', part => { stdout += part; });
  child.stderr.setEncoding('utf8').on('data', part => { stderr += part; });
  child.stdin.end();
  const [status] = await once(child, 'close');
  if (status !== 0) throw Error('Release process exited ' + status + ': ' + stderr.replaceAll(mockKey, '[hidden]'));
  return stdout.trim();
}

async function inTerminal(executable, args, childEnv, action) {
  const emulator = new Terminal({ cols: 108, rows: 32, allowProposedApi: true });
  const receipt = join(dir, 'exit-' + randomBytes(5).toString('hex') + '.json');
  // Keep a console owner until the child's final output and actual exit status have been collected.
  const supervisor = [
    "const result = require('node:child_process').spawnSync(process.argv[2], process.argv.slice(3), {stdio:'inherit'});",
    "require('node:fs').writeFileSync(process.argv[1], JSON.stringify({code:result.status, signal:result.signal}));",
    'setTimeout(() => process.exit(result.status ?? 1), 250);',
  ].join('\n');
  const term = pty.spawn(process.execPath, ['-e', supervisor, receipt, executable, ...args],
    { cols: 108, rows: 32, cwd: install, env: childEnv });
  let raw = '', exited = false;
  term.onData(data => { raw += data; emulator.write(data); });
  const done = new Promise(ok => term.onExit(e => { exited = true; ok(e.exitCode); }));
  const screen = () => Array.from({ length: emulator.rows }, (_, i) =>
    emulator.buffer.active.getLine(emulator.buffer.active.viewportY + i)?.translateToString(true) ?? '').join('\n');
  const wait = async (check, label) => {
    const end = Date.now() + 45000;
    while (!check()) {
      if (Date.now() >= end || exited) throw Error(label + '\n' + screen().replaceAll(mockKey, '[hidden]'));
      await delay(45);
    }
  };
  try {
    await action(term, screen, wait);
    const exit = await Promise.race([done, delay(25000, null, { ref: false })]);
    if (exit !== 0) {
      const native = await readFile(receipt, 'utf8').catch(() => 'pending');
      throw Error('Terminal exit ' + exit + ', child exit ' + native + '\n' + screen().replaceAll(mockKey, '[hidden]'));
    }
    assert.deepEqual(JSON.parse(await readFile(receipt, 'utf8')), { code: 0, signal: null });
    assert.ok(!raw.includes(mockKey), 'hidden input was echoed to the terminal');
  } finally {
    if (!exited) term.kill();
    emulator.dispose();
  }
}

const requests = [];
const openaiRequests = [];
let releaseFirst;
const first = new Promise(ok => { releaseFirst = ok; });
const replies = [
  { type: 'tool_use', name: 'read', input: { file_path: 'double.cjs' } },
  { type: 'tool_use', name: 'edit', input: { file_path: 'double.cjs', old_string: 'n + 2', new_string: 'n * 2' } },
  { type: 'tool_use', name: 'pwsh', input: {
    command: 'node --test --experimental-test-isolation=none --test-reporter=tap verify.cjs', description: 'Run project test',
  } },
  { type: 'text', text: '收件人测试完成。' },
];
const server = createServer(async (req, res) => {
  if (req.method !== 'POST' || !['/v1/messages', '/v1/responses'].includes(req.url)) { res.writeHead(404).end(); return; }
  const chunks = [];
  for await (const part of req) chunks.push(part);
  const body = JSON.parse(Buffer.concat(chunks));
  if (req.url === '/v1/responses') {
    if (req.headers.authorization !== 'Bearer ' + openaiKey) { res.writeHead(401).end(); return; }
    const index = openaiRequests.push(body) - 1;
    responsesReply(res, index === 0 ? { type: 'function_call', id: 'fc_math', call_id: 'call_math', name: 'read',
      arguments: JSON.stringify({ file_path: 'double.cjs' }) } : { type: 'message', id: 'msg_math', role: 'assistant',
      status: 'completed', content: [{ type: 'output_text', text: 'Portable OpenAI test passed.', annotations: [] }] }, index);
    return;
  }
  if (req.headers['x-api-key'] !== mockKey && req.headers.authorization !== 'Bearer ' + mockKey) {
    res.writeHead(401).end(); return;
  }
  const index = requests.push(body) - 1;
  if (!index) await first;
  messagesReply(res, replies[index] ?? replies.at(-1), index);
});

try {
  await Promise.all([appHome, project, env.TEMP].map(
    path => mkdir(path, { recursive: true })));
  const version = JSON.parse(await readFile(join(install, 'app/package.json'), 'utf8')).version;
  assert.equal(await run(cmd, ['/d', '/c', 'naiwa-code.cmd', '--version']), 'Naiwa Code ' + version);
  assert.match(await run(cmd, ['/d', '/c', 'naiwa-code.cmd', '--help']), /--setup/);
  console.log('Bundled launcher works without a system Node or npm.');

  // Exercise DPAPI directly without a model request. The encrypted file lives only in this test profile.
  const keyProbe = join(dir, 'key-probe.mjs');
  const firstRun = pathToFileURL(join(install, 'app/src/first-run.mjs')).href;
  await writeFile(keyProbe, [
    'import { prepareKey, StartupPrompts } from ' + JSON.stringify(firstRun) + ';',
    "import { createHash } from 'node:crypto';",
    "const setup = process.argv[2] === 'prompt';",
    "const provider = process.argv[3] ?? 'deepseek-official';",
    'const prompts = new StartupPrompts();',
    'try { await prepareKey(process.env.NAIWA_HOME, { provider, interactive: setup, setup, promptIfMissing: true }, prompts); } finally { await prompts.close(); }',
    "const key = process.env[provider === 'openai' ? 'OPENAI_API_KEY' : 'DEEPSEEK_API_KEY'] ?? '';",
    "const digest = createHash('sha256').update(key).digest('hex');",
    "process.stdout.write(digest + '\\n', () => process.exit(0));",
  ].join('\n'));
  await inTerminal(bundledNode, [keyProbe, 'prompt'], env, async (term, screen, wait) => {
    await wait(() => screen().includes('隐藏输入'), 'secret input');
    term.write(mockKey + '\r');
    await wait(() => screen().includes('[y/N]'), 'encrypted storage choice');
    term.write('y\r');
  });
  const cipher = await readFile(join(appHome, 'deepseek-key.dpapi'), 'utf8');
  assert.ok(cipher.length > 60 && !cipher.includes(mockKey));
  assert.equal(await run(bundledNode, [keyProbe]), digest);
  await inTerminal(bundledNode, [keyProbe, 'prompt', 'openai'], env, async (term, screen, wait) => {
    await wait(() => screen().includes('OpenAI API Key'), 'OpenAI secret input');
    term.write(openaiKey + '\r');
    await wait(() => screen().includes('[y/N]'), 'OpenAI encrypted storage choice');
    term.write('y\r');
  });
  const openaiCipher = await readFile(join(appHome, 'openai-key.dpapi'), 'utf8');
  assert.ok(openaiCipher.length > 60 && openaiCipher !== cipher && !openaiCipher.includes(mockKey));
  await assert.rejects(run(cmd, ['/d', '/c', 'naiwa-code.cmd', '--model', 'opena', '--forget-key']), /--forget-key/);
  assert.equal(await readFile(join(appHome, 'deepseek-key.dpapi'), 'utf8'), cipher);
  assert.equal(await readFile(join(appHome, 'openai-key.dpapi'), 'utf8'), openaiCipher);
  assert.equal(await run(bundledNode, [keyProbe, 'read', 'openai']), createHash('sha256').update(openaiKey).digest('hex'));
  assert.equal(await run(bundledNode, [keyProbe, 'read', 'openai'], { ...env, OPENAI_BASE_URL: 'http://127.0.0.1:1/v1' }),
    createHash('sha256').update('').digest('hex'));
  await run(cmd, ['/d', '/c', 'naiwa-code.cmd', '--model', 'openai', '--forget-key']);
  await assert.rejects(stat(join(appHome, 'openai-key.dpapi')), { code: 'ENOENT' });
  assert.equal(await run(bundledNode, [keyProbe]), digest);
  await run(cmd, ['/d', '/c', 'naiwa-code.cmd', '--forget-key']);
  await assert.rejects(stat(join(appHome, 'deepseek-key.dpapi')), { code: 'ENOENT' });
  console.log('Masked OpenAI and DeepSeek keys passed account encryption, independent restore and removal, and custom-endpoint isolation.');

  await writeFile(join(project, 'double.cjs'), 'module.exports = n => n + 2;\n');
  await writeFile(join(project, 'verify.cjs'), [
    "const test = require('node:test');", "const assert = require('node:assert/strict');",
    "console.log('RUNTIME ' + process.execPath);",
    "test('recipient doubles four', () => assert.equal(require('./double.cjs')(4), 8));",
  ].join('\n'));
  await new Promise((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
  const local = { ...env, DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + server.address().port };
  await inTerminal(cmd, ['/d', '/q', '/c', 'naiwa-code.cmd'], local, async (term, screen, wait) => {
    await wait(() => screen().includes('项目目录 ›'), 'first-launch project selection');
    term.write('"' + project + '"\r');
    await wait(() => screen().includes('隐藏输入'), 'first-launch secret prompt');
    term.write(mockKey + '\r');
    await wait(() => screen().includes('待命'), 'TUI ready');
    term.write('修复 double 并运行测试\r');
    await wait(() => requests.length > 0 && screen().includes('锅盖返场'), 'waiting film and first authenticated request');
    term.write('\x1bOR');
    await wait(() => screen().includes('缩小短片') && screen().includes('工作记录'), 'F3 enlarged the film beside the work log');
    term.write('\x1bOR');
    await wait(() => screen().includes('放大短片'), 'F3 restored the default picture');
    term.write('\x1b[15~');
    await wait(() => screen().includes('纸飞机回信'), 'F5 changed the film');
    term.write('/pet link\r');
    await wait(() => screen().includes('http://127.0.0.1:'), 'pet opens while the portable main task is busy');
    term.write('/pet off\r');
    await wait(() => screen().includes('奶蛙桌宠已关闭'), 'pet closes without stopping the main task');
    releaseFirst();
    await wait(() => screen().includes('本轮完成') && screen().includes('收件人测试完成'), 'finished task');
    term.write('/exit\r');
  });
  assert.equal(await readFile(join(project, 'double.cjs'), 'utf8'), 'module.exports = n => n * 2;\n');
  assert.equal(requests.length, 4);
  assert.equal(requests[0].model, 'deepseek-flash');
  const output = requests.at(-1).messages.at(-1).content[0].content[0].text;
  assert.match(output, /ok 1 - recipient doubles four/);
  assert.match(output.toLowerCase().replaceAll('\\', '/'), /runtime\/node\.exe/);
  assert.match(output, /# fail 0/);
  console.log('Portable TUI selected a Chinese path, used the recipient key, switched films, edited a file and passed its test with the bundled runtime.');
  await inTerminal(cmd, ['/d', '/q', '/c', 'naiwa-code.cmd', project], local, async (term, screen, wait) => {
    await wait(() => screen().includes('隐藏输入'), 'drop a project on the launcher');
    term.write('\r');
    await wait(() => screen().includes('待命'), 'browse the TUI without a key');
    term.write('/exit\r');
  });
  assert.equal(requests.length, 4);
  console.log('Dropping a project folder and browsing without a key passed.');
  const openaiEnv = { ...env, OPENAI_BASE_URL: 'http://127.0.0.1:' + server.address().port + '/v1', OPENAI_API_KEY: openaiKey };
  assert.equal(await run(cmd, ['/d', '/c', 'naiwa-code.cmd', '--cwd', project, '--model', 'openai', 'Read double.cjs'], openaiEnv),
    'Portable OpenAI test passed.');
  assert.equal(openaiRequests.length, 2);
  assert.equal(openaiRequests[0].model, 'gpt-5.4-mini');
  assert.match(JSON.stringify(openaiRequests[1].input.find(item => item.type === 'function_call_output')), /n \* 2/);
  console.log('The bundled launcher authenticated to the local OpenAI Responses service and completed a real file read.');
} finally {
  releaseFirst();
  server.closeAllConnections();
  if (server.listening) await new Promise(ok => server.close(ok));
  assert.equal(dirname(resolve(dir)), parent);
  assert.ok(basename(dir).startsWith('naiwa-recipient-'));
  await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
}
// node-pty can retain a Windows helper handle after both native exits were verified.
process.exit(0);
