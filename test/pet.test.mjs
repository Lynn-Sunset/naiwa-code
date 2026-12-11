import assert from 'node:assert/strict';
import { createServer, get } from 'node:http';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client';
import { PetCompanion } from '../src/pet/companion.mjs';
import { modelRoute, SessionRuntime } from '../src/runtime.mjs';
import { Workbench } from '../src/tui/workbench.mjs';
import { runTurn } from '../src/turn.mjs';
import { messagesReply, responsesReply } from '../test-support/messages.mjs';

const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFElEQVR4nGPUSLFhwAaYsIoOWgkAoaQA2JsNH9EAAAAASUVORK5CYII=';
function success(text, id) {
  return { type: 'message', id: 'msg_' + id, role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }] };
}

test('pet stays live during a real main turn, reads a screenshot and tool evidence, and relays only on request', { timeout: 160000 }, async () => {
  const root = resolve(tmpdir()), dir = await mkdtemp(join(root, 'naiwa-pet-test-'));
  const project = join(dir, 'project'), home = join(dir, 'archive');
  const original = { OPENAI_API_KEY: process.env.OPENAI_API_KEY, DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY };
  process.env.OPENAI_API_KEY = 'openai-pet-fixture'; process.env.DEEPSEEK_API_KEY = 'deepseek-pet-fixture';
  const holding = Promise.withResolvers(), release = Promise.withResolvers();
  const petCalls = [], mainCalls = [], dsCalls = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    if (req.url === '/v1/messages' && (req.headers['x-api-key'] === 'deepseek-pet-fixture' || req.headers.authorization === 'Bearer deepseek-pet-fixture')) {
      dsCalls.push(body); messagesReply(res, { type: 'text', text: 'deepseek companion' }, dsCalls.length); return;
    }
    if (req.url !== '/v1/responses' || req.headers.authorization !== 'Bearer openai-pet-fixture') { res.writeHead(403).end(); return; }
    if (JSON.stringify(body).includes('你是奶蛙，陪用户')) {
      petCalls.push(body); responsesReply(res, success('side reply ' + petCalls.length, 'pet' + petCalls.length), petCalls.length); return;
    }
    mainCalls.push(body);
    if (mainCalls.length === 1) {
      responsesReply(res, { type: 'function_call', id: 'fc_receipt', call_id: 'call_receipt', name: 'read',
        arguments: JSON.stringify({ file_path: 'note.txt' }) }, 30); return;
    }
    holding.resolve(); await release.promise;
    responsesReply(res, success('main finished', 'main'), 31);
  });
  let runtime, pet, activeTurn;
  try {
    await mkdir(project); await writeFile(join(project, 'note.txt'), 'pet-test-evidence');
    await new Promise((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
    const base = 'http://127.0.0.1:' + server.address().port;
    const ui = new Workbench({ cwd: project, model: 'openai/gpt-5.4-mini', preferences: join(dir, 'appearance.json'), onInterrupt() {} });
    runtime = new SessionRuntime(selection => {
      const route = modelRoute(selection);
      const patches = [fileURLToPath(new URL('../config/naiwa.patch.yml', import.meta.url))];
      if (route.provider === 'openai') patches.push(fileURLToPath(new URL('../config/openai.patch.yml', import.meta.url)));
      return new DeepSeekHarness({ ...route, cwd: project, processCwd: project, profile: 'sdk', dshHome: home, patches,
        env: { ...process.env, OPENAI_BASE_URL: base + '/v1', DEEPSEEK_BASE_URL: base, NAIWA_OPENAI_MODEL: route.model, DSH_TELEMETRY_DISABLED: '1' } });
    }, project);
    runtime.home = home; runtime.storageRoot = dir;
    await runtime.activate(ui.model); ui.setSession(runtime.current.id);
    let launched = 0;
    pet = new PetCompanion(runtime, ui, async () => { launched++; });
    ui.openPet = () => pet.open();
    ui.keypress('', { name: 'f6' });
    const url = new URL(await pet.open(true));
    const token = url.hash.slice(1), session = ui.sessionId, model = ui.model;
    const api = (path, body, extra = {}) => fetch(url.origin + '/api/' + path, { method: body ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', ...extra },
      body: body ? JSON.stringify(body) : undefined });
    const talk = async body => (await (await api('chat', body)).text()).trim().split('\n').map(line => JSON.parse(line));
    assert.equal(launched, 1);
    assert.equal((await fetch(url.origin + '/api/state')).status, 403);
    assert.equal((await api('state', null, { origin: 'https://outside.invalid' })).status, 403);
    const foreignHostStatus = await new Promise((ok, fail) => {
      get(url.origin + '/api/state', { headers: { host: 'outside.invalid', authorization: 'Bearer ' + token } }, res => {
        res.resume();
        ok(res.statusCode);
      }).on('error', fail);
    });
    assert.equal(foreignHostStatus, 403);
    assert.equal((await fetch(url.origin + '/art/cycle.webp')).headers.get('content-type'), 'image/webp');
    activeTurn = runTurn(runtime, 'Read note.txt and wait', ui);
    await Promise.race([holding.promise, activeTurn.then(() => { throw Error('main turn finished before its tool result'); })]);
    const state = await (await api('state')).json();
    assert.ok(state.tools.some(tool => tool.name === 'read' && !tool.pending && tool.tail.includes('pet-test-evidence')));
    const log = await (await api('log?session=' + session + '&index=' + state.tools[0].index)).json();
    assert.match(log.output, /pet-test-evidence/);
    const image = { name: 'pond.png', mediaType: 'image/png', data: pixel };
    const chat = { session, model, id: 'message-one', text: 'Explain the screenshot', image };
    const frames = await talk(chat);
    assert.equal(frames.at(-1).done?.answer, 'side reply 1', JSON.stringify(frames));
    assert.ok(frames.some(frame => frame.delta));
    assert.ok(JSON.stringify(petCalls[0].input).includes('input_image'));
    assert.ok(JSON.stringify(petCalls[0].input).includes('pet-test-evidence'));
    assert.ok(!petCalls[0].tools?.length);
    assert.equal((await talk(chat)).at(-1).done.id, frames.at(-1).done.id);
    const follow = (await talk({ session, model, id: 'message-two', text: 'Follow up' })).at(-1);
    assert.equal(follow.done?.answer, 'side reply 2', JSON.stringify(follow));
    assert.ok(JSON.stringify(petCalls[1].input).includes('input_image'));
    assert.ok(JSON.stringify(petCalls[1].input).includes('side reply 1'));
    const fetched = await api('image?session=' + session + '&id=' + frames.at(-1).done.id);
    assert.equal(Buffer.from(await fetched.arrayBuffer()).toString('base64'), pixel);
    ui.insert('preserved draft');
    const relay = { session, model, id: 'relay-once', text: '/exit as quoted subject' };
    const receipt = await (await api('relay', relay)).json();
    assert.match(receipt.answer, /已排入/);
    assert.equal((await (await api('relay', relay)).json()).id, receipt.id);
    assert.equal(ui.queueSize, 1);
    assert.equal(ui.editor.text, 'preserved draft');
    assert.equal(mainCalls.length, 2);
    assert.doesNotMatch(JSON.stringify(mainCalls), /side reply|Explain the screenshot/);
    release.resolve(); assert.equal(await activeTurn, true);
    assert.equal(await ui.readTask(), '桌宠转达：\n/exit as quoted subject');
    const idle = ui.readTask();
    assert.match((await (await api('relay', { ...relay, id: 'relay-idle', text: 'Continue' })).json()).answer, /已交给/);
    assert.equal(await idle, '桌宠转达：\nContinue');
    await runtime.activate('deepseek-flash'); ui.model = runtime.model; ui.setSession(runtime.current.id);
    assert.equal((await api('history?session=' + session)).status, 409);
    assert.deepEqual(await (await api('history?session=' + ui.sessionId)).json(), []);
    assert.equal((await api('relay', relay)).status, 409);
    const ds = (await talk({ session: ui.sessionId, model: ui.model, id: 'deepseek-chat', text: '你好' })).at(-1);
    assert.equal(ds.done?.answer, 'deepseek companion', JSON.stringify(ds));
    assert.equal(dsCalls[0].model, 'deepseek-flash');
    assert.doesNotMatch(JSON.stringify(dsCalls[0]), /side reply|input_image|Explain the screenshot/);
    await pet.close();
    await assert.rejects(fetch(url.origin + '/api/state'));
    await runtime.activate(model, session); ui.model = model; ui.setSession(session);
    const restored = new PetCompanion(runtime, ui);
    try { assert.deepEqual(restored.history.list(session).map(row => row.kind), ['chat', 'chat', 'relay', 'relay']); }
    finally { await restored.close(); }
    ui.close();
  } finally {
    release.resolve();
    if (activeTurn) await activeTurn.catch(() => {});
    await pet?.close(); await runtime?.close();
    server.closeAllConnections();
    if (server.listening) await new Promise(ok => server.close(ok));
    for (const [key, value] of Object.entries(original)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    assert.equal(dirname(resolve(dir)), root); assert.ok(basename(dir).startsWith('naiwa-pet-test-'));
    await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }
});
