import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl';
import { plain } from './terminal.mjs';
import { selectionId } from './runtime.mjs';

async function readSetting(file) {
  try { return JSON.parse(await readFile(file, 'utf8')).value; }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
}

async function writeSetting(file, value) {
  await mkdir(dirname(file), { recursive: true });
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, JSON.stringify({ value }) + '\n', { flag: 'wx', mode: 0o600 });
    await rename(temp, file);
  } finally { await unlink(temp).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
}

export function userText(event) {
  if (event.type !== 'user/message' || event.data.source?.kind !== 'user') return '';
  return (event.data.content || []).filter(block => block.type === 'text').map(block => plain(block.text)).join('\n');
}

export function recordedModel(events) {
  let pending, used;
  for (const event of events) {
    if (event.type === 'model/selection') pending = selectionId(event.data);
    if (event.type === 'request/header') {
      used = selectionId(event.data.header.config);
      if (pending === used) pending = undefined;
    }
  }
  return pending ?? used;
}

function summarize(header, events) {
  let first, title, turns = 0;
  for (const event of events) {
    if (event.type === 'session/title') title = event.data.title;
    else {
      const prompt = userText(event);
      if (prompt) { turns++; first ??= prompt.replace(/\s+/g, ' ').trim().slice(0, 72); }
    }
  }
  return { id: header.id, title: title || first || '未命名会话', model: recordedModel(events), turns, updated: events.at(-1)?.time ?? header.createdAt };
}

export class SessionHistory {
  constructor(home) {
    this.home = home;
    this.summaries = new Map();
  }

  defaultModel() { return readSetting(join(this.home, 'naiwa', 'model.json')); }
  saveModel(model) { return writeSetting(join(this.home, 'naiwa', 'model.json'), model); }
  nameFile(id) { return join(this.home, 'naiwa', 'names', createHash('sha256').update(id).digest('hex') + '.json'); }
  async label(id) {
    const value = await readSetting(this.nameFile(id));
    return typeof value === 'string' ? { title: value } : value ?? {};
  }
  async rename(id, text, model) {
    const name = plain(text).replace(/\s+/g, ' ').trim();
    if (!name || [...name].length > 100) throw new Error('会话名称需要 1 至 100 个字符。');
    await writeSetting(this.nameFile(id), { title: name, model });
    return name;
  }

  async backend() {
    if (!this.ready) {
      this.ctx = new Context();
      this.ready = this.ctx.plugin(Jsonl, { root: join(this.home, 'sessions') }).then(() => this.ctx.sessionPersistence);
    }
    return this.ready;
  }

  async readEvents(backend, id) {
    const reader = await backend.open(id, 'read');
    try { return (await reader.read()).events; }
    finally { await reader.close(); }
  }

  async read(id) {
    const backend = await this.backend();
    const snap = await backend.stat(id);
    if (!snap || snap.header.origin === 'subagent') throw new Error('找不到项目会话 ' + plain(id));
    return this.readEvents(backend, id);
  }

  async summarizeSnapshot(backend, snap) {
    const { id } = snap.header;
    let entry = this.summaries.get(id);
    if (!entry || entry.revision !== snap.revision) {
      let summary;
      try { summary = summarize(snap.header, await this.readEvents(backend, id)); }
      catch { return { ...summarize(snap.header, []), title: '暂时无法读取', unreadable: true }; }
      entry = { revision: snap.revision, summary };
      this.summaries.set(id, entry);
    }
    const label = await this.label(id);
    return { ...entry.summary, title: label.title || entry.summary.title, model: entry.summary.model || label.model };
  }

  async summary(id) {
    const backend = await this.backend();
    const snap = await backend.stat(id);
    if (!snap || snap.header.origin === 'subagent') return null;
    return this.summarizeSnapshot(backend, snap);
  }

  async list() {
    const backend = await this.backend();
    const snapshots = (await backend.list()).filter(s => s.header.origin !== 'subagent');
    const liveIds = new Set(snapshots.map(s => s.header.id));
    for (const id of this.summaries.keys()) if (!liveIds.has(id)) this.summaries.delete(id);
    const rows = new Array(snapshots.length);
    let next = 0;
    const workers = Array.from({ length: Math.min(8, snapshots.length) }, async () => {
      while (next < snapshots.length) {
        const index = next++;
        rows[index] = await this.summarizeSnapshot(backend, snapshots[index]);
      }
    });
    await Promise.all(workers);
    return rows.sort((a, b) => b.updated - a.updated || a.id.localeCompare(b.id));
  }

  async close() { if (this.ctx) await this.ctx.fiber.dispose(); }
}
