import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setImmediate as nextTick } from 'node:timers/promises';
import test from 'node:test';
import { CompletionSound, completionClip } from '../src/completion-sound.mjs';
import { runTurn } from '../src/turn.mjs';

test('the bundled WAV is the original three-second Naiwa Punk character laugh', async () => {
  const bytes = await readFile(completionClip);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), 'd046f1f8b4a351c5c860e5a2a2090cb50e3686b60744db1b09801166f4c6fe22');
  assert.equal(bytes.toString('ascii', 8, 12), 'WAVE');
  assert.equal(bytes.readUInt32LE(40) / bytes.readUInt32LE(28), 3);
});

test('completed task sounds play in order and exiting cancels pending playback', async () => {
  const playing = [];
  const sound = new CompletionSound({ play: signal => new Promise((done, fail) => {
    playing.push(done);
    signal.addEventListener('abort', () => fail(signal.reason), { once: true });
  }), onUnavailable: () => assert.fail('intentional stop should stay quiet') });
  sound.enqueue(); sound.enqueue(); sound.enqueue();
  await nextTick();
  assert.equal(playing.length, 1);
  playing[0]();
  await nextTick();
  assert.equal(playing.length, 2);
  sound.stop();
  sound.enqueue();
  await sound.drain();
  assert.equal(playing.length, 2);
});

test('an unavailable audio device leaves the queue usable and reports once', async () => {
  let attempts = 0, warnings = 0;
  const sound = new CompletionSound({ play: async () => {
    if (++attempts < 3) throw new Error('no output');
  }, onUnavailable: () => { warnings++; } });
  sound.enqueue(); sound.enqueue(); sound.enqueue();
  await sound.drain();
  assert.equal(warnings, 1);
  assert.equal(attempts, 3);
});

test('only a successful live root task enqueues a laugh, once across all its native turns', async t => {
  const parent = resolve(tmpdir());
  const root = await mkdtemp(join(parent, 'naiwa-audio-'));
  t.after(() => {
    assert.equal(dirname(resolve(root)), parent);
    assert.ok(basename(root).startsWith('naiwa-audio-'));
    return rm(root, { recursive: true, force: true });
  });
  const cwd = join(root, 'work'), home = join(root, 'home');
  await mkdir(cwd);
  let plays = 0;
  const sound = { enqueue() { plays++; } };
  const done = { kind: 'completed' }, abort = { kind: 'aborted', reason: { kind: 'user' } };
  for (const step of [
    { roots: 2, reason: done, expected: 1 },
    { roots: 0, reason: done, expected: 1 }, // State-only command with a child notification.
    { roots: 1, reason: abort, expected: 1 },
    { roots: 1, reason: { kind: 'error' }, expected: 1 },
    { roots: 1, throws: true, expected: 1 },
    { earlyStop: true, expected: 1 },
    { roots: 1, reason: done, expected: 2 },
  ]) {
    const ui = { startTurn(_prompt, stop) { if (step.earlyStop) stop(); }, redraw() {}, notify() {}, finish() {}, note() {} };
    const session = { id: 'root', async run(_prompt, { onNotification }) {
      assert.ok(!step.earlyStop);
      const events = [];
      function event(sessionId, type, data) {
        const record = { type, data };
        if (sessionId === session.id) events.push(record);
        onNotification({ method: 'session.event', params: { sessionId, event: record } });
      }
      event('child', 'turn/start', { turn: 1 });
      event('child', 'turn/end', { turn: 1, reason: done });
      for (let turn = 1; turn <= step.roots; turn++) {
        event('root', 'turn/start', { turn });
        if (step.throws) throw new Error('interrupted transport');
        event('root', 'turn/end', { turn, reason: step.reason });
      }
      return { finishReason: step.reason.kind, events };
    } };
    await runTurn({ current: session, cwd, home, storageRoot: home, async readDirectory(signal) { signal.throwIfAborted(); return cwd; } }, 'task', ui, sound);
    assert.equal(plays, step.expected);
  }
});
