import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { builtins, CommandLibrary, commandParts, expandTemplate, filterOptions, findCommand } from '../src/commands.mjs';
import { CommandSession } from '../src/dispatch.mjs';
import { SessionRuntime } from '../src/runtime.mjs';

test('custom commands load per scope, expand literal arguments and coexist with invalid or reserved files', async t => {
  const parent = resolve(tmpdir());
  const dir = await mkdtemp(join(parent, 'naiwa-commands-'));
  t.after(() => {
    assert.equal(dirname(resolve(dir)), parent);
    assert.ok(basename(dir).startsWith('naiwa-commands-'));
    return rm(dir, { recursive: true, force: true });
  });
  const library = new CommandLibrary(join(dir, 'repo'), join(dir, 'home'));
  await library.create('user', 'review', '个人版', '个人模板');
  const file = await library.create('project', '/review', '检查文件', '审阅 $ARGUMENTS\n再次查看 $ARGUMENTS');
  await library.create('project', '概览', '项目范围', '概览');
  await writeFile(join(library.dirs.project, 'oops.md'), '---\n无结束行');
  await writeFile(join(library.dirs.project, 'resume.md'), '不可覆盖');
  assert.match((await library.reload()).join('\n'), /oops\.md/);
  assert.equal(findCommand(library.items, 'sessions').name, 'resume');
  assert.equal(findCommand(library.items, 'review').scope, 'project');
  assert.equal(filterOptions(library.items, '检查文件')[0].value, 'review');
  assert.equal(filterOptions(library.items, '模型')[0].value, 'model');
  const args = '$& $1 $$ ' + String.fromCharCode(96) + ' 上下文';
  assert.equal(expandTemplate(findCommand(library.items, 'review'), args), '审阅 ' + args + '\n再次查看 ' + args);
  assert.equal(expandTemplate(findCommand(library.items, '概览'), '项目甲'), '概览\n\n项目甲');
  await assert.rejects(library.create('project', 'models', '', 'hello'), /内置/);
  await assert.rejects(library.create('project', '../outside', '', 'hello'), /名称/);
  await assert.rejects(library.create('project', 'review', '', '覆盖'), /已存在/);
  assert.match(await readFile(file.path, 'utf8'), /审阅/);
  await rm(file.path);
  await library.reload();
  assert.equal(findCommand(library.items, 'review').scope, 'user');
  assert.deepEqual(commandParts('/概览 两个 参数\n第二行'), { name: '概览', args: '两个 参数\n第二行' });
  assert.equal(commandParts('/src/app.mjs'), null);
});

test('failed model or session changes keep the current native session and release candidate clients', async () => {
  const records = new Set(), clients = [];
  const runtime = new SessionRuntime(model => {
    const c = {
      async start() { if (model === 'bad-start') throw new Error('start failed'); },
      session(id = 'session-original') { return { id, async getWorkingDirectory() { records.add(id); return process.cwd(); } }; },
      async resumeSession(id) {
        if (!records.has(id) || model === 'bad-resume') throw new Error('resume failed');
        return this.session(id);
      },
      async close() { this.closed = true; },
    };
    clients.push(c);
    return c;
  });
  await runtime.activate('flash');
  await runtime.materialize();
  const original = runtime.current;
  await assert.rejects(runtime.activate('bad-start', original.id), /start failed/);
  assert.equal(runtime.current, original);
  assert.equal(clients[0].closed, undefined);
  await assert.rejects(runtime.activate('flash', 'missing'), /resume failed/);
  assert.equal(runtime.current, original);
  await assert.rejects(runtime.activate('bad-resume', original.id), /resume failed/);
  assert.equal(runtime.current.id, original.id);
  assert.equal(runtime.model, 'flash');
  assert.equal(runtime.durable, true);
  assert.equal(runtime.clients.size, 1);
  await runtime.activate('pro', original.id);
  assert.equal(runtime.current.id, original.id);
  assert.equal(runtime.model, 'pro');
  await runtime.close();
  assert.ok(clients.every(c => c.closed));
});

test('fresh sessions defer startup, share a handshake, and can cancel waiting without admitting a task', async () => {
  let starts = 0, handles = 0, reads = 0, closes = 0;
  const gate = Promise.withResolvers();
  const runtime = new SessionRuntime(() => ({
    session() { return { id: 's' + ++handles, async getWorkingDirectory() { reads++; return process.cwd(); } }; },
    async start() { starts++; await gate.promise; }, async close() { closes++; },
  }));
  await runtime.activate('flash');
  await runtime.activate('flash');
  assert.equal(runtime.current.id, 's2');
  assert.equal(starts, 0);
  const warm = runtime.connect(), stop = new AbortController();
  const first = runtime.readDirectory(stop.signal);
  stop.abort();
  await assert.rejects(first, { name: 'AbortError' });
  assert.equal(reads, 0);
  gate.resolve(); await warm;
  assert.equal(await runtime.readDirectory(), process.cwd());
  assert.equal(reads, 1); assert.equal(starts, 1);
  await runtime.close(); assert.equal(closes, 1);
});

test('an initialization failure leaves the draft session available for the next explicit attempt', async () => {
  let attempts = 0;
  const runtime = new SessionRuntime(() => ({
    session: () => ({ id: 'draft', async getWorkingDirectory() { return process.cwd(); } }),
    async start() { if (++attempts === 1) throw new Error('handshake failed'); }, async close() {},
  }));
  await runtime.activate('flash');
  await assert.rejects(runtime.readDirectory(), /handshake failed/);
  assert.equal(runtime.durable, false);
  assert.equal(await runtime.readDirectory(), process.cwd());
  assert.equal(runtime.current.id, 'draft'); assert.equal(attempts, 2);
  await runtime.close();
});

test('/cd handles pasted paths, home, previous directory and cancellation as local commands', async () => {
  const paths = [], notes = [];
  const runtime = {
    cwd: process.cwd(), previousDirectory: dirname(process.cwd()),
    async changeDirectory(path) { paths.push(path); return path; },
  };
  const commands = new CommandSession({ runtime, library: { items: builtins }, interactive: true,
    terminal: { async ask() { return null; } }, ui: { note(message) { notes.push(message); } } });
  const windowsPath = '\\\\server\\share\\奶蛙 & Co';
  for (const input of [windowsPath, '"' + windowsPath + '"', "'" + windowsPath + "'"]) {
    await commands.dispatch('/cd ' + input);
  }
  await commands.dispatch('/cd ..');
  await commands.dispatch('/cd ~');
  await commands.dispatch('/cd ~/示例');
  await commands.dispatch('/cd -');
  await commands.dispatch('/cd');
  commands.interactive = false;
  await commands.dispatch('/cd');
  assert.match(notes.at(-1), /用法.*\/cd/);
  await assert.rejects(commands.dispatch('/cd ""'), /目录路径/);
  assert.deepEqual(paths, [windowsPath, windowsPath, windowsPath, '..', homedir(), join(homedir(), '示例'), runtime.previousDirectory]);
});

test('SessionRuntime reuses live same-provider client for /model, /new and /resume with rollback on failure', async () => {
  const spawns = [], calls = [], released = [];
  const durableSessions = new Set();
  const runtime = new SessionRuntime(model => {
    let seq = 0, currentModel = model;
    spawns.push(model);
    const harness = {
      client: {
        async request(method, params) {
          calls.push([method, params]);
          if (method === 'naiwa/select-model') {
            if (params.model === 'invalid-model') throw new Error('unknown model');
            currentModel = params.model;
            return { provider: params.provider, model: params.model };
          }
          if (method === 'naiwa/release-session') {
            released.push(params.sessionId);
            return true;
          }
          throw new Error('unexpected ' + method);
        },
      },
      async start() {},
      session(id = 'session-' + ++seq) {
        return { id, async getWorkingDirectory() { durableSessions.add(id); return process.cwd(); },
          async setWorkingDirectory(dir) { durableSessions.add(id); return dir; } };
      },
      async resumeSession(id) {
        if (!durableSessions.has(id)) throw new Error('missing session ' + id);
        return this.session(id);
      },
      async close() { this.closed = true; },
      get selectedModel() { return currentModel; },
    };
    return harness;
  });
  await runtime.activate('deepseek-flash');
  await runtime.materialize();
  const firstId = runtime.current.id;
  assert.equal(spawns.length, 1);

  // Same-provider model switch reuses existing client without spawning a new process.
  await runtime.activate('deepseek-v4-pro', firstId);
  assert.equal(spawns.length, 1);
  assert.equal(runtime.model, 'deepseek-v4-pro');
  assert.equal(runtime.current.id, firstId);

  // Failed model switch preserves current model and session.
  await assert.rejects(runtime.activate('invalid-model', firstId), /unknown model/);
  assert.equal(runtime.model, 'deepseek-v4-pro');
  assert.equal(spawns.length, 1);

  // /new reuses same client and releases previous durable session.
  await runtime.activate('deepseek-v4-pro');
  const secondId = runtime.current.id;
  assert.notEqual(secondId, firstId);
  assert.equal(spawns.length, 1);
  assert.deepEqual(released, [firstId]);
  await runtime.materialize();

  // Failed /resume restores default route and keeps current session open.
  await assert.rejects(runtime.activate('deepseek-flash', 'nonexistent'), /missing session/);
  assert.equal(runtime.current.id, secondId);
  assert.equal(runtime.model, 'deepseek-v4-pro');
  assert.deepEqual(released, [firstId]);

  // Successful /resume on same provider reuses client and releases secondId.
  await runtime.activate('deepseek-flash', firstId);
  assert.equal(spawns.length, 1);
  assert.equal(runtime.current.id, firstId);
  assert.equal(runtime.model, 'deepseek-flash');
  assert.deepEqual(released, [firstId, secondId]);

  // Cross-provider switch spawns a new client.
  await runtime.activate('openai/gpt-5.4-mini', firstId);
  assert.equal(spawns.length, 2);
  assert.equal(runtime.model, 'openai/gpt-5.4-mini');
  await runtime.close();
});
