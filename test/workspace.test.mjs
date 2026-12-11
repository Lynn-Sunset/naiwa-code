import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import test from 'node:test';
import { git } from '../src/files.mjs';
import { beginReview, finishReview, loadReview, saveReview, workingReview } from '../src/review.mjs';
import { mentionAt } from '../src/tui/path-picker.mjs';
import { Workbench } from '../src/tui/workbench.mjs';

async function fixture(t) {
  const parent = resolve(tmpdir());
  const root = await mkdtemp(join(parent, 'naiwa-work-'));
  t.after(() => {
    assert.equal(dirname(resolve(root)), parent);
    assert.ok(basename(root).startsWith('naiwa-work-'));
    return rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  return root;
}

const press = (ui, name) => ui.keypress('', { name });
test('directory completion, recent folders and quoted file mentions use the same working directory', async t => {
  const root = await fixture(t), sub = join(root, '模块 A');
  await mkdir(sub);
  await writeFile(join(sub, 'hello world.js'), 'const frog = "奶蛙";\nsecond line\n');
  const ui = new Workbench({ cwd: root, preferences: join(root, 'prefs.json'), onInterrupt() {} });
  ui.setSession('frog');
  const target = ui.browseDirectory();
  ui.insert('模');
  await ui.browser.ready;
  assert.equal(ui.menu.items[0].value, sub);
  press(ui, 'tab');
  assert.equal(ui.field.text, sub + sep);
  await ui.browser.ready;
  press(ui, 'return');
  assert.equal(await target, sub);
  ui.changeWorkingDirectory(sub);
  const recents = ui.browseDirectory();
  await ui.browser.ready;
  assert.ok(ui.menu.items.some(item => item.value === root && item.detail === '最近访问'));
  press(ui, 'escape');
  assert.equal(await recents, null);
  assert.equal(JSON.parse(await readFile(ui.preferences)).recent[0], sub);
  ui.editor = { text: '请读  完成后总结', caret: 3 };
  ui.insert('@"hello w');
  await ui.browser.ready;
  await ui.browser.previewReady;
  assert.match(ui.menu.preview, /1  const frog/);
  press(ui, 'tab');
  assert.equal(ui.editor.text, '请读 @"hello world.js" 完成后总结');
  assert.equal(ui.browser, null);
  const address = 'send to a@site.example';
  assert.equal(mentionAt({ text: address, caret: address.length }), null);
  ui.editor = { text: '', caret: 0 };
  ui.insert('解释@hello');
  await ui.browser.ready;
  press(ui, 'return');
  assert.equal(ui.editor.text, '解释 @"hello world.js" ');
  ui.changeWorkingDirectory(root);
  ui.editor = { text: '', caret: 0 };
  const next = ui.readTask();
  ui.insert('/cd 模');
  await ui.browser.ready;
  press(ui, 'return');
  assert.equal(await next, '/cd 模'); // The typed address stays literal until explicitly completed.
  ui.close();
});

test('queued tasks keep their session and approval input has priority over stop', async t => {
  const cwd = await fixture(t);
  let stops = 0;
  const ui = new Workbench({ cwd, preferences: join(cwd, 'settings.json'), onInterrupt() {} });
  ui.setSession('A');
  ui.startTurn('working', () => { stops++; });
  ui.insert('first'); press(ui, 'return');
  ui.insert('second'); press(ui, 'return');
  assert.equal(ui.queueSize, 2);
  const approval = ui.ask('allow?', undefined, 'approval');
  press(ui, 'escape');
  assert.equal(await approval, 'n');
  assert.equal(stops, 0);
  press(ui, 'escape'); press(ui, 'escape');
  assert.equal(stops, 1);
  ui.finish('', undefined, true);
  ui.setSession('B');
  assert.equal(ui.queueSize, 0);
  ui.setSession('A');
  assert.equal(await ui.readTask(), 'first');
  assert.equal(await ui.readTask(), 'second');
  assert.equal(ui.queueSize, 0);
  ui.close();
});

test('Git review keeps staged, unstaged and turn changes to the same file separate, including across a commit', async t => {
  const root = await fixture(t);
  const file = join(root, '奶蛙 notes.txt');
  await git(root, ['init', '-q']);
  await writeFile(file, 'base\n');
  await writeFile(join(root, 'removed.txt'), 'remove me\n');
  await git(root, ['add', '.']);
  const commit = () => git(root, ['-c', 'user.name=Naiwa', '-c', 'user.email=naiwa@localhost', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'test']);
  await commit();
  await writeFile(file, 'staged\n'); await git(root, ['add', '--', '奶蛙 notes.txt']);
  await writeFile(file, 'before\n');
  await writeFile(join(root, 'old.txt'), 'untracked before\n');
  const before = await beginReview(root);
  const existing = workingReview(before).entries;
  assert.ok(existing.some(e => e.group === '当前 · 已暂存' && e.lines.includes('+staged')));
  assert.ok(existing.some(e => e.group === '当前 · 未暂存' && e.lines.includes('+before')));
  await writeFile(file, 'after\n');
  await unlink(join(root, 'removed.txt'));
  await writeFile(join(root, 'new.txt'), 'new file\n');
  await git(root, ['add', '--', 'new.txt', 'removed.txt', '奶蛙 notes.txt']); await commit();
  const review = await finishReview(before);
  assert.equal(review.incomplete, false);
  const own = review.entries.filter(e => e.group === '本轮');
  assert.deepEqual(new Set(own.map(e => e.name)), new Set(['new.txt', 'removed.txt', '奶蛙 notes.txt']));
  const key = own.find(e => e.name === '奶蛙 notes.txt');
  assert.equal(key.plus, 1); assert.equal(key.minus, 1);
  assert.ok(key.lines.includes('-before') && key.lines.includes('+after'));
  assert.equal(own.find(e => e.name === 'removed.txt').status, '删除');
  assert.equal(own.find(e => e.name === 'new.txt').status, '新增');
  assert.ok(review.entries.some(e => e.name === 'old.txt' && e.group === '轮前 · 未跟踪'));
  await saveReview(root, 'session-x', review);
  assert.deepEqual(await loadReview(root, 'session-x'), review);
  assert.equal(await loadReview(root, 'session-y'), null);
});

test('Git batches preserve binary boundaries, empty and duplicate blobs, and skip oversized previews', async t => {
  const root = await fixture(t);
  await git(root, ['init', '-q']);
  const names = ['带 空格.txt', 'copy.txt', 'empty.txt', 'binary.bin', 'large.bin'];
  if (process.platform !== 'win32') names.push('line\nbreak.txt');
  for (const name of names) {
    const content = name === 'large.bin' ? Buffer.alloc(550000, 65) : name === 'binary.bin' ? Buffer.from([0, 10, 0]) :
      name === 'empty.txt' ? '' : 'base\n';
    await writeFile(join(root, name), content);
  }
  await git(root, ['add', '.']);
  await git(root, ['-c', 'user.name=Naiwa', '-c', 'user.email=naiwa@localhost', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'fixture']);
  for (const name of names) await writeFile(join(root, name), 'replacement\n');
  const start = await beginReview(root);
  const entries = workingReview(start).entries;
  assert.equal(entries.length, names.length);
  const lookup = name => entries.find(e => e.name === name);
  assert.match(lookup('binary.bin').lines[0], /二进制/);
  assert.match(lookup('large.bin').lines[0], /预览限额/);
  assert.equal(lookup('empty.txt').plus, 1);
  for (const name of names.filter(n => !['empty.txt', 'binary.bin', 'large.bin'].includes(n))) {
    assert.ok(lookup(name).lines.includes('-base'));
    assert.ok(lookup(name).lines.includes('+replacement'));
  }
  await assert.rejects(beginReview(root, undefined, AbortSignal.abort()), { name: 'AbortError' });
});

test('non-Git review detects edits, empty additions, binary changes and deletions, excluding its own home', async t => {
  const root = await fixture(t), ignored = join(root, 'state');
  await mkdir(ignored);
  await writeFile(join(root, 'existing'), 'before\n');
  await writeFile(join(root, 'deleted'), 'gone\n');
  await writeFile(join(root, 'bin'), Buffer.from([0, 1]));
  const before = await beginReview(root, ignored);
  await writeFile(join(root, 'existing'), 'after\n');
  await unlink(join(root, 'deleted'));
  await writeFile(join(root, 'bin'), Buffer.from([0, 2]));
  await writeFile(join(root, 'empty'), '');
  await writeFile(join(ignored, 'session'), 'ignored');
  const { entries } = await finishReview(before);
  assert.equal(entries.length, 4);
  assert.deepEqual(entries.map(e => e.name), ['bin', 'deleted', 'empty', 'existing']);
  assert.match(entries[0].lines[0], /二进制/);
  assert.equal(entries[1].minus, 1);
  assert.equal(entries[2].status, '新增');
  assert.ok(entries[3].lines.includes('-before') && entries[3].lines.includes('+after'));
});
