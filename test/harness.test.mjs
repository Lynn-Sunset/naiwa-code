import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { messagesReply, responsesReply } from '../test-support/messages.mjs';

const entry = fileURLToPath(new URL('../bin/naiwa-code.mjs', import.meta.url));

async function invoke(workspace, env, args, input = '') {
  const child = spawn(process.execPath, [entry, '--cwd', workspace, ...args], {
    env, windowsHide: true, timeout: 90_000, stdio: 'pipe',
  });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', s => { stdout += s; });
  child.stderr.setEncoding('utf8').on('data', s => { stderr += s; });
  const completion = once(child, 'close');
  child.stdin.end(input);
  const [code] = await completion;
  return { code, stdout, stderr };
}

test('OpenAI BYOK runs a Responses tool loop and resumes the same conversation across providers', { timeout: 180_000 }, async t => {
  const root = resolve(tmpdir());
  const dir = await mkdtemp(join(root, 'naiwa-openai-'));
  t.after(() => {
    assert.equal(dirname(resolve(dir)), root);
    assert.ok(basename(dir).startsWith('naiwa-openai-'));
    return rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  });
  const project = join(dir, 'project');
  await mkdir(project);
  await writeFile(join(project, 'receipt.txt'), 'the-pond-receipt');
  const openaiKey = 'local-fixture-openai', deepseekKey = 'local-fixture-deepseek';
  const openai = [], deepseek = [];
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') { res.writeHead(405).end(); return; }
    const chunks = [];
    for await (const data of req) chunks.push(data);
    const body = JSON.parse(Buffer.concat(chunks));
    if (req.url === '/v1/responses' && req.headers.authorization === 'Bearer ' + openaiKey) {
      const index = openai.push(body);
      const item = index === 1 ? { type: 'function_call', id: 'fc_1', call_id: 'call_1',
        name: 'read', arguments: JSON.stringify({ file_path: 'receipt.txt' }) } :
        { type: 'message', id: 'msg_' + index, role: 'assistant',
          content: [{ type: 'output_text', text: 'OpenAI reply ' + index, annotations: [] }] };
      responsesReply(res, item, index);
    } else if (req.url === '/v1/messages' && (req.headers['x-api-key'] === deepseekKey || req.headers.authorization === 'Bearer ' + deepseekKey)) {
      deepseek.push(body);
      messagesReply(res, { type: 'text', text: 'DeepSeek reply' }, 1);
    } else res.writeHead(403).end();
  });
  await new Promise((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
  t.after(() => new Promise(ok => server.close(ok)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const env = { ...process.env, NAIWA_HOME: join(dir, 'home'), NAIWA_SOUND: '0', DSH_TELEMETRY_DISABLED: '1',
    OPENAI_BASE_URL: base + '/v1', DEEPSEEK_BASE_URL: base };
  delete env.NAIWA_MODEL;
  delete env.OPENAI_API_KEY;
  delete env.DEEPSEEK_API_KEY;
  const missing = await invoke(project, { ...env, DEEPSEEK_API_KEY: deepseekKey }, ['--model', 'openai', 'missing key']);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /OPENAI_API_KEY/);
  assert.equal(openai.length + deepseek.length, 0);
  env.OPENAI_API_KEY = openaiKey;
  const first = await invoke(project, env, ['--model', 'openai', 'Read receipt.txt']);
  assert.equal(first.code, 0, first.stderr);
  assert.equal(first.stdout.trim(), 'OpenAI reply 2');
  assert.equal(openai[0].model, 'gpt-5.4-mini');
  assert.ok(openai[0].tools.some(tool => tool.name === 'read'));
  assert.ok(openai[1].input.some(item => item.type === 'function_call_output' && JSON.stringify(item.output).includes('the-pond-receipt')));
  const session = first.stderr.match(/会话 (session-[\w-]+)/)?.[1];
  assert.ok(session);
  env.DEEPSEEK_API_KEY = deepseekKey;
  const switched = await invoke(project, env, ['--resume', session, '/model flash']);
  assert.equal(switched.code, 0, switched.stderr);
  const next = await invoke(project, env, ['--resume', session, 'Continue in DeepSeek']);
  assert.equal(next.code, 0, next.stderr);
  assert.equal(deepseek[0].model, 'deepseek-flash');
  assert.match(JSON.stringify(deepseek[0].messages), /OpenAI reply 2/);
  const back = await invoke(project, env, ['--resume', session, '/model gpt-5.4-mini']);
  assert.equal(back.code, 0, back.stderr);
  const resumed = await invoke(project, env, ['--resume', session, 'Continue in OpenAI']);
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.equal(resumed.stdout.trim(), 'OpenAI reply 3');
  assert.ok(resumed.stderr.includes(session));
  assert.match(JSON.stringify(openai[2].input), /DeepSeek reply/);
  assert.doesNotMatch(JSON.stringify([openai, deepseek]), /local-fixture-(openai|deepseek)/);
});

test('actual Harness reads, edits, runs a project test and resumes using a loopback model', { timeout: 180_000 }, async t => {
  const temp = resolve(tmpdir());
  const dir = await mkdtemp(join(temp, 'naiwa-test-'));
  t.after(() => {
    assert.equal(dirname(resolve(dir)), temp);
    assert.ok(basename(dir).startsWith('naiwa-test-'));
    return rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  });
  const workspace = join(dir, '示例 project');
  const target = join(workspace, '模块 A');
  await mkdir(target, { recursive: true });
  const file = join(target, 'greeting.txt');
  await writeFile(join(workspace, 'greeting.txt'), 'root-original\n');
  await writeFile(join(workspace, 'greeting-root-only.txt'), 'outer\n');
  await writeFile(file, 'hello-original\n');
  await writeFile(join(target, 'greeting.test.cjs'), [
    "const test = require('node:test');",
    "const assert = require('node:assert/strict');",
    "const { readFileSync } = require('node:fs');",
    "test('naiwa greeting check', () => assert.equal(readFileSync('greeting.txt', 'utf8').trim(), 'hello-naiwa'));",
  ].join('\n'));
  const shell = process.platform === 'win32' ? 'pwsh' : 'bash';
  const replies = [
    { type: 'tool_use', name: 'read', input: { file_path: 'greeting.txt' } },
    { type: 'tool_use', name: 'edit', input: { file_path: 'greeting.txt', old_string: 'hello-original', new_string: 'hello-naiwa' } },
    { type: 'tool_use', name: shell, input: {
      command: 'node --test --experimental-test-isolation=none --test-reporter=tap greeting.test.cjs',
      description: 'Run the greeting regression test',
    } },
    { type: 'text', text: '修改完成。' },
    { type: 'tool_use', name: 'glob', input: { pattern: 'greeting*.txt' } },
    { type: 'text', text: '已恢复上次会话。' },
  ];
  const requests = [];
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/messages') {
      res.writeHead(404).end();
      return;
    }
    const body = [];
    for await (const chunk of req) body.push(chunk);
    requests.push(JSON.parse(Buffer.concat(body)));
    const index = requests.length - 1;
    messagesReply(res, replies[index] ?? { type: 'text', text: 'unexpected request' }, index);
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const env = { ...process.env, NAIWA_HOME: join(dir, 'home'), NAIWA_MODEL: 'deepseek-flash', NAIWA_SOUND: '0',
    DEEPSEEK_API_KEY: 'naiwa-loopback-test', DEEPSEEK_BASE_URL: `http://127.0.0.1:${server.address().port}`,
    DSH_PERMISSION_MODE: 'workspace-write', DSH_TELEMETRY_DISABLED: '1' };
  // The fixture is a separate project. Let its own node --test start a fresh test runner.
  delete env.NODE_TEST_CONTEXT;
  const navigation = await invoke(workspace, env, ['/cd "模块 A"']);
  assert.equal(navigation.code, 0, navigation.stderr);
  assert.ok(navigation.stderr.includes('工作目录 ' + target), navigation.stderr);
  assert.equal(requests.length, 0);
  const session = navigation.stderr.match(/会话 (session-[\w-]+)/)?.[1];
  assert.ok(session);
  const first = await invoke(workspace, env, ['--resume', session], '请修改 greeting.txt\n');
  assert.equal(first.code, 0, first.stderr);
  assert.equal(first.stdout.trim(), '修改完成。');
  assert.equal(await readFile(file, 'utf8'), 'hello-naiwa\n');
  assert.equal(await readFile(join(workspace, 'greeting.txt'), 'utf8'), 'root-original\n');
  assert.match(first.stderr, /› read\s+greeting.txt/);
  assert.match(first.stderr, /› edit\s+greeting.txt/);
  assert.ok(first.stderr.includes('› ' + shell));
  assert.match(JSON.stringify(requests[0].system), /Naiwa Code/);
  assert.match(JSON.stringify(requests[1].messages.at(-1)), /hello-original/);
  const output = requests[3].messages.at(-1).content[0].content[0].text;
  assert.match(output, /^ok 1 - naiwa greeting check/m);
  assert.match(output, /^# fail 0/m);
  assert.ok(first.stderr.includes('会话 ' + session));
  const permission = await invoke(workspace, env, ['--resume', session, '/permission read-only']);
  assert.equal(permission.code, 0, permission.stderr);
  const review = await invoke(workspace, env, ['--resume', session, '/diff greeting.txt']);
  assert.equal(review.code, 0, review.stderr);
  assert.match(review.stderr, /greeting\.txt\s+本轮 · 修改 · \+1 −1/);
  assert.match(review.stderr, /-hello-original[\s\S]*\+hello-naiwa/);
  assert.equal(requests.length, 4);
  const second = await invoke(workspace, env, ['--resume', session, '上一次改了什么？']);
  assert.equal(second.code, 0, second.stderr);
  assert.equal(second.stdout.trim(), '已恢复上次会话。');
  assert.equal(requests.length, 6);
  assert.match(JSON.stringify(requests[4].messages), /修改完成。/);
  assert.match(JSON.stringify(requests[4].messages), /hello-naiwa/);
  const found = JSON.stringify(requests[5].messages.at(-1));
  assert.match(found, /greeting\.txt/);
  assert.doesNotMatch(found, /greeting-root-only/);
  const withoutModel = { ...env };
  delete withoutModel.NAIWA_MODEL;
  const select = await invoke(workspace, withoutModel, ['/model pro']);
  assert.equal(select.code, 0, select.stderr);
  const subsequent = await invoke(workspace, withoutModel, ['/status']);
  assert.match(subsequent.stderr, /模型 deepseek-v4-pro/);
  const restored = await invoke(workspace, withoutModel, ['--resume', session, '/status']);
  assert.equal(restored.code, 0, restored.stderr);
  assert.match(restored.stderr, /模型 deepseek-flash/);
  assert.ok(restored.stderr.includes('工作目录 ' + target), restored.stderr);
  const saved = await invoke(workspace, withoutModel, ['/new 跨进程空会话']);
  assert.equal(saved.code, 0, saved.stderr);
  const picker = await invoke(workspace, withoutModel, ['/resume']);
  assert.equal(picker.code, 0, picker.stderr);
  assert.match(picker.stderr, /跨进程空会话/);
  assert.match(picker.stderr, /请修改 greeting\.txt/);
  assert.equal(requests.length, 6);
});
